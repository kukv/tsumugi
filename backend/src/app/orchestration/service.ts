// オーケストレーターとエージェントのやり取り(ws_* の道具と、利用者が直接送ったことの知らせ)のユースケースと、
// それが使う境界の型(Go の internal/app/orchestration/service.go に当たる)。
// Go はソケット(wsapi)から Service を呼んでいた。TS では Service が WsHandlers を満たし、wsTools に渡すと道具の処理になる。
// Go の Members は WsHandlers の list にした(呼ぶのは ws_ls だけ)。Handoff の本体は handoff.ts に置く。
import type * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ValidationError } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { isQueued } from "../session/errors";
import * as handoffImpl from "./handoff";
import type { Member, SpawnInput, WsHandlers } from "./tools";

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Spawner はタスクにエージェントを 1 体増やし、まだブランチの無いエージェントのブランチを切る。実装は task.Service。
export interface Spawner {
  // spawn の ref はチェックアウトの名前かリポのフルパス。proposed はブランチ名で、渡していなければ空の値。
  spawn(id: task.ID, ref: string, proposed: branch.Name, signal?: AbortSignal): Promise<agent.Agent>;
  // cutBranch は caller の worktree にブランチを切り、切った名前を返す。
  cutBranch(id: task.ID, caller: agent.ID, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name>;
}

// Sessions はエージェントのプロセスに届ける。実装は session.Manager。
// deliver は、記録して溜めたがまだ流していないとき(起動か送信に失敗した)だけ、QueuedError を投げる。
// enqueue は記録して溜めるだけで、起動しない(次に起動したときに先に流れる)。
export interface Sessions {
  deliver(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
  enqueue(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
  send(id: agent.ID, text: string, signal?: AbortSignal): Promise<void>;
  status(id: agent.ID): agent.Status;
}

// Timeline はエージェントの記録を読む(昇格の引き継ぎの要約に使う)。実装は infra/filestore(session.TimelineRepository と同じもの)。
export interface Timeline {
  // list は記録を古い順に返す。ファイルがなければ空。
  list(id: agent.ID, signal?: AbortSignal): Promise<timeline.Event[]>;
}

export type Deps = {
  readonly tasks: Tasks;
  readonly spawner: Spawner;
  readonly sessions: Sessions;
  readonly timeline: Timeline;
  readonly now: () => Date;
};

const emptyInstruction = "最初の指示が空です。エージェントに渡す指示を書いてください";
const emptyText = "本文が空です。送る文を書いてください";

// errText はエラーの文(Go の err.Error())。
function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class Service implements WsHandlers {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // spawn はオーケストレーター caller の依頼で input.repo のリポにエージェントを増やし、最初の指示 input.instruction を届ける。
  // Spawner.spawn が返ってから deliver する(Manager のロックの中で呼ぶと close と止め合う)。
  //
  // エージェントを作ったあとで指示を届けられなかったときは、作ったことと、ws_spawn をやり直さないことを書いたエラーを投げる
  // (やり直すと同じリポに 2 体目ができる)。指示が溜まっていれば、QueuedError を cause に持ったまま投げる。
  // 指示が空なら、何も作らずに ValidationError を投げる。
  async spawn(caller: agent.ID, input: SpawnInput, signal?: AbortSignal): Promise<agent.Agent> {
    requireText(input.instruction, emptyInstruction);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    t.requireOrchestrator(caller);
    const a = await this.deps.spawner.spawn(t.id, input.repo, input.branch, signal);
    try {
      await this.deps.sessions.deliver(
        a.id,
        userMessage(this.deps, timeline.fromOrchestrator, "", input.instruction),
        signal,
      );
    } catch (e) {
      // 業務上の分岐: 溜めてあるかどうかで、オーケストレーターにしてほしいことが変わる
      if (isQueued(e)) {
        throw new Error(
          `エージェント ${a.name.toString()} を作りましたが、起動できませんでした。最初の指示は溜めてあり、次に起動したときに届きます。ws_spawn をやり直さないでください: ${errText(e)}`,
          { cause: e },
        );
      }
      throw new Error(
        `エージェント ${a.name.toString()} を作りましたが、最初の指示を届けられませんでした。ws_spawn はやり直さず、ws_msg で指示を送ってください: ${errText(e)}`,
        { cause: e },
      );
    }
    return a;
  }

  // branch はエージェント caller の依頼で、担当の worktree にブランチ name を切り、切った名前を返す。
  async branch(caller: agent.ID, name: branch.Name, signal?: AbortSignal): Promise<branch.Name> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    return this.deps.spawner.cutBranch(t.id, caller, name, signal);
  }

  // message は caller から to にメッセージを届ける。宛先の決まりは Task.recipient に任せる。本文が空なら ValidationError。
  // 記録して溜めたがまだ流していないとき(宛先を起動できなかった)は、QueuedError をそのまま投げる。
  // 受け付けた(次に起動したときに届く)ので、ws_msg はこれを道具のエラーにせず、送り直さないよう伝える。
  async message(caller: agent.ID, to: agent.Name, text: string, signal?: AbortSignal): Promise<void> {
    requireText(text, emptyText);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    const rcpt = t.recipient(caller, to);
    const sender = t.agent(caller);
    await this.deps.sessions.deliver(rcpt.id, userMessage(this.deps, sender.name.toString(), "", text), signal);
  }

  // list は caller と同じタスクのエージェント(オーケストレーターは含めない)と、それぞれの状態を返す(Go の Members)。
  async list(caller: agent.ID, signal?: AbortSignal): Promise<Member[]> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    return members(this.deps, t);
  }

  // sendFromUser は利用者が画面から id に書いたメッセージを送り、オーケストレーターのいるタスクのエージェントなら、
  // 書いたことをオーケストレーターにも知らせる。
  // send が通ったあとは、知らせが溜まっただけ(QueuedError)でも記録の前に失敗しても、ログに残して成功にする。
  // 知らせは通知にすぎず、エージェントには届いているので、エラーを返すと利用者が送り直し、エージェントに二重に届くため。
  async sendFromUser(id: agent.ID, text: string, signal?: AbortSignal): Promise<void> {
    const t = await this.deps.tasks.findByAgent(id, signal);
    const a = t.agent(id);
    await this.deps.sessions.send(id, text, signal);
    const o = t.userCopyTo(id);
    if (!o.ok) {
      return;
    }
    try {
      await this.deps.sessions.deliver(o.value.id, userMessage(this.deps, "", a.name.toString(), text), signal);
    } catch (e) {
      console.error("オーケストレーターに利用者の発言を知らせられません", {
        agent: id.toString(),
        orchestrator: o.value.id.toString(),
        err: errText(e),
      });
    }
  }

  // handoff は昇格したタスク t で、今のエージェントへの知らせ、オーケストレーターへの引き継ぎ、最初の指示を届ける。
  // 本体は handoff.ts。
  handoff(t: task.Task, firstMessage: string, signal?: AbortSignal): Promise<void> {
    return handoffImpl.handoff(this.deps, t, firstMessage, signal);
  }
}

// members は t のエージェント(オーケストレーターは含めない)と、それぞれの今の状態。
export function members(d: Deps, t: task.Task): Member[] {
  return t.agents.map((a) => ({ agent: a, status: d.sessions.status(a.id) }));
}

// userMessage は利用者の側(user)のメッセージの記録を、今の時刻で作る(Go の Service.message)。
// from は送り手、to は利用者が書いた宛先。
export function userMessage(d: Deps, from: string, to: string, text: string): timeline.Event {
  return new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleUser, from, to, text, at: d.now() });
}

// requireText は本文が空白だけでないことを確かめる。空なら msg を理由にした ValidationError を投げる
// (空のまま届けると、宛先には「［X より］」だけが流れる)。
function requireText(text: string, msg: string): void {
  if (trimSpace(text) === "") {
    throw new ValidationError(msg);
  }
}
