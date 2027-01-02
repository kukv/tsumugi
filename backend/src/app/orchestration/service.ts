// リードとエージェントのやり取り(ws_* の道具と、利用者が直接送ったことの知らせ)のユースケースと、
// それが使う境界の型。
// Service が WsHandlers を満たし、wsTools に渡すと道具の処理になる。
// 一覧は WsHandlers の list(呼ぶのは ws_ls だけ)。queueHandoff の本体は handoff.ts に置く。
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import * as branch from "../../domain/branch/branch";
import { errorText, ValidationError } from "../../domain/errors";
import type * as model from "../../domain/model/model";
import type * as settings from "../../domain/settings/settings";
import { trimSpace } from "../../domain/strings";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";
import type { Ask } from "../session/cli";
import { isQueued } from "../session/errors";
import type { RewriteInput, Rewritten } from "../session/rewrite";
import type { Incoming, Received } from "../session/session";
import { chooseAI } from "./choose";
import * as handoffImpl from "./handoff";
import type { Deleted, AddInput, Approved, Member, Spawned, SpawnInput, WsHandlers } from "./tools";

// Tasks はエージェント(リードを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Added は Spawner.add の結果(task.Service.add と同じ形)。added はこの呼び出しで足したか
// (もうあったなら false で、checkout は今のもの)。
export type Added = {
  readonly checkout: task.Checkout;
  readonly added: boolean;
};

// Spawner はタスクにリポを足し、エージェントを 1 体増やし、まだブランチの無いエージェントのブランチを切り、エージェントの spec を承認し、エージェントを閉じて開き直す。
// 実装は task.Service。
export interface Spawner {
  // add の ref はリポの名前か本体の絶対パス。base はデフォルトブランチで、渡していなければ undefined。
  // もうタスクにあれば何もせず、今のチェックアウトを added: false で返す。
  add(id: task.ID, ref: string, base: branch.Name | undefined, signal?: AbortSignal): Promise<Added>;
  // requireSpawnable は ref(add と同じ)のリポに spawn できるかを、リポを足す前に分かる理由で確かめる。何も書き換えない。
  requireSpawnable(id: task.ID, ref: string, proposed: branch.Name | undefined, signal?: AbortSignal): Promise<void>;
  // spawn の ref はチェックアウトの名前かリポのフルパス。proposed はブランチ名で、渡していなければ undefined。
  // title は画面に出す表示名。choice は作るエージェントの選択で、その AI がオフなら ConflictError。
  // review が真なら作るエージェントを承認待ちに、偽なら承認済みにする。
  spawn(
    id: task.ID,
    ref: string,
    proposed: branch.Name | undefined,
    title: agent.Title,
    choice: model.Choice,
    review: boolean,
    signal?: AbortSignal,
  ): Promise<agent.Agent>;
  // cutBranch は caller の worktree にブランチを切り、切った名前を返す。
  cutBranch(id: task.ID, caller: agent.ID, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name>;
  // cutLeadBranch はリードの worktree(名前が worktree のチェックアウト)にブランチを切り、切った名前を返す。
  cutLeadBranch(id: task.ID, worktree: agent.Name, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name>;
  // approve は名前のエージェントの spec を承認済みにして保存する。通したら true、もう承認済みなら何もせず false。
  approve(id: task.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean>;
  // closeAgent はエージェントを止めて閉じる。閉じたら true、もう閉じていれば何もせず false。
  // busyToo が偽なら、作業中か返事待ちのエージェントは ConflictError。
  closeAgent(id: agent.ID, busyToo: boolean, signal?: AbortSignal): Promise<boolean>;
  // reopenAgent は閉じたエージェントを開き直す。起動はしない。開き直したら true、閉じていなければ何もせず false。
  reopenAgent(id: agent.ID, signal?: AbortSignal): Promise<boolean>;
  // deleteAgents は閉じたエージェントを消し、失うものがあって消さなかったものを返す。discard なら変更ごと全部消す。
  deleteAgents(ids: readonly agent.ID[], discard: boolean, signal?: AbortSignal): Promise<readonly task.Remains[]>;
}

// Sessions はエージェントのプロセスに届ける。実装は session.Manager。
// deliver は、記録して溜めたがまだ流していないとき(起動か送信に失敗した)だけ、QueuedError を投げる。
// enqueue は記録して溜めるだけで、起動しない(次に起動したときに先に流れる)。
export interface Sessions {
  deliver(id: agent.ID, ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void>;
  enqueue(id: agent.ID, ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void>;
  send(id: agent.ID, text: string, attachments: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void>;
  // receive は別の PC から届いた文を記録して渡す。記録していなければ投げる。
  receive(id: agent.ID, m: Incoming, signal?: AbortSignal): Promise<Received>;
  // rewrite は利用者の発言を書き直してやり直す。書き直せなければ ConflictError。
  rewrite(id: agent.ID, input: RewriteInput, signal?: AbortSignal): Promise<Rewritten>;
  status(id: agent.ID): agent.Status;
  // refreshSandbox は動いている id のプロセスに、いまのタスクで組み直したサンドボックスの範囲を送る。投げない。
  refreshSandbox(id: agent.ID, signal?: AbortSignal): Promise<void>;
  // notify は利用者に向けた知らせを id の会話に残す。エージェントには送らない。
  notify(id: agent.ID, text: string): Promise<void>;
  // planUsage は AI ごとのプランの使用率を返す。取れていない AI は入れない。
  planUsage(signal?: AbortSignal): Promise<usage.Plans>;
}

// SettingsReader は今の設定を返す。実装は infra/filestore。
export interface SettingsReader {
  load(signal?: AbortSignal): Promise<settings.Settings>;
}

// ModelLister は ai の、最後に取れたモデルの一覧を返す(取れていなければ空)。実装は infra/filestore。
export interface ModelLister {
  last(ai: model.AI, signal?: AbortSignal): Promise<readonly model.Model[]>;
}

// Timeline はエージェントの記録を読む(ソロから移したときの引き継ぎの要約に使う)。実装は infra/filestore(session.TimelineRepository と同じもの)。
export interface Timeline {
  // list は記録を古い順に返す。ファイルがなければ空。
  list(id: agent.ID, signal?: AbortSignal): Promise<timeline.Event[]>;
}

// Reviews は、タスクのワークスペースがエージェントに spec の承認を求めるかを引く。
export interface Reviews {
  required(t: task.Task, signal?: AbortSignal): Promise<boolean>;
}

export type Deps = {
  readonly tasks: Tasks;
  readonly spawner: Spawner;
  readonly sessions: Sessions;
  readonly timeline: Timeline;
  readonly reviews: Reviews;
  readonly settings: SettingsReader;
  readonly models: ModelLister;
  readonly now: () => Date;
};

const emptyInstruction = "最初の指示が空です。エージェントに渡す指示を書いてください";
const emptyText = "本文が空です。送る文を書いてください";
const emptySpec = "spec が空です。spec の本文を書いてください";
const discardAll = "変更ごと消すときは、エージェントの名前を 1 体ずつ渡してください";
const specGuide = "ws_approve で通すか、ws_msg で理由を送って差し戻してください。";
const rewrittenHead = "（前の発言を書き直しました）";
const withdrawnNotice = "この前に届いた spec の承認の依頼は取り下げです。";
const approvedNotice = "リードが spec を承認しました。実装に入ってください。";

export class Service implements WsHandlers {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // spawn はリード caller の依頼で input.repo のリポにエージェントを増やし、最初の指示 input.instruction を届ける。
  // リポがタスクにまだ無ければ、先に足す(もうあれば add は何もしない)。足せなければ作らない。
  // 足す前に分かる理由(ブランチ名・ブランチの空き・上限)は、足す前に Spawner.requireSpawnable で断る。
  // 使う AI とモデルも足す前に決める(choose.ts)。自動なら、選んだ AI と理由や作業の種類を、作ったエージェントと caller の会話に残す。
  // 後でしか分からない理由で作れなかったときは、足したリポを残し、この呼び出しで足したときだけ、そう書き足したエラーを投げる。
  // Spawner.spawn が返ってから deliver する(Manager のロックの中で呼ぶと close と止め合う)。
  // 足したあとは、作れても作れなくても、動いている caller にサンドボックスの範囲を送り直す。
  //
  // エージェントを作ったあとで指示を届けられなかったときは、作ったことと、ws_spawn をやり直さないことを書いたエラーを投げる
  // (やり直すと同じリポに 2 体目ができる)。指示が溜まっていれば、QueuedError を cause に持ったまま投げる。
  // 指示が空なら、何も作らずに ValidationError を投げる。
  async spawn(caller: agent.ID, input: SpawnInput, review: boolean, ask: Ask, signal?: AbortSignal): Promise<Spawned> {
    requireText(input.instruction, emptyInstruction);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireLead(t, caller);
    await this.deps.spawner.requireSpawnable(t.id, input.repo, input.branch, signal);
    const { choice, note } = await chooseAI(this.deps, t.spawnChoice, input, ask, signal);
    const added = await this.deps.spawner.add(t.id, input.repo, undefined, signal);
    try {
      const a = await spawnKeeping(this.deps, t.id, added, input, choice, review, signal);
      if (note.notice !== undefined) await this.notifyAuto(a.id, caller, input.title, note.notice);
      try {
        await this.deps.sessions.deliver(
          a.id,
          userMessage(this.deps, timeline.fromLead, undefined, input.instruction),
          signal,
        );
      } catch (e) {
        // 業務上の分岐: 溜めてあるかどうかで、リードにしてほしいことが変わる
        if (isQueued(e)) {
          throw new Error(
            `エージェント ${a.name.toString()} を作りましたが、起動できませんでした。最初の指示は溜めてあり、次に起動したときに届きます。ws_spawn をやり直さないでください: ${errorText(e)}`,
            { cause: e },
          );
        }
        throw new Error(
          `エージェント ${a.name.toString()} を作りましたが、最初の指示を届けられませんでした。ws_spawn はやり直さず、ws_msg で指示を送ってください: ${errorText(e)}`,
          { cause: e },
        );
      }
      return { agent: a, note: note.result };
    } finally {
      // 足したリポと作ったエージェントの worktree を、動いているリードの範囲に入れる。
      // 作れなくても届けられなくても、足したリポと作った worktree は残るので組み直す。
      // 取り消されても残りうるので、signal は渡さない
      await this.deps.sessions.refreshSandbox(caller);
    }
  }

  // notifyAuto は、自動で作ったこと(選んだ AI と理由、作業の種類)の知らせ text を、作ったエージェント id とリード caller の会話に残す。
  // エージェントはもう作ってあるので、残せなくてもログに残すだけにする。
  private async notifyAuto(id: agent.ID, caller: agent.ID, title: agent.Title, text: string): Promise<void> {
    const notices = [
      [id, text],
      [caller, `「${title.toString()}」は${text}`],
    ] as const;
    for (const [to, body] of notices) {
      try {
        await this.deps.sessions.notify(to, body);
      } catch (e) {
        console.error("自動で作ったエージェントの知らせを残せません", { agent: to.toString(), err: errorText(e) });
      }
    }
  }

  // add はリード caller の依頼で、タスクに input.repo のリポを足す。
  async add(caller: agent.ID, input: AddInput, signal?: AbortSignal): Promise<Added> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireLead(t, caller);
    const added = await this.deps.spawner.add(t.id, input.repo, input.base, signal);
    // 足したリポを、動いているリードの範囲に入れる。取り消されても足したリポは残りうるので、signal は渡さない
    await this.deps.sessions.refreshSandbox(caller);
    return added;
  }

  // branch は caller の依頼でブランチ name を切り、切った名前を返す。
  // worktree を渡したらリードの依頼で、その worktree に切る(リードでなければ ConflictError)。
  // 渡さなければエージェントの依頼で、担当の worktree に切る。
  async branch(
    caller: agent.ID,
    name: branch.Name,
    worktree: agent.Name | undefined,
    signal?: AbortSignal,
  ): Promise<branch.Name> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    if (worktree !== undefined) {
      task.requireLead(t, caller);
      return this.deps.spawner.cutLeadBranch(t.id, worktree, name, signal);
    }
    return this.deps.spawner.cutBranch(t.id, caller, name, signal);
  }

  // message は caller から to にメッセージを届ける。宛先の決まりは task.recipient に任せる。本文が空なら ValidationError。
  // 記録して溜めたがまだ流していないとき(宛先を起動できなかった)は、QueuedError をそのまま投げる。
  // 受け付けた(次に起動したときに届く)ので、ws_msg はこれを道具のエラーにせず、送り直さないよう伝える。
  async message(caller: agent.ID, to: agent.Name, text: string, signal?: AbortSignal): Promise<void> {
    requireText(text, emptyText);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    const rcpt = task.recipient(t, caller, to);
    const sender = t.agent(caller);
    await this.deps.sessions.deliver(rcpt.id, userMessage(this.deps, sender.name.toString(), undefined, text), signal);
  }

  // submitSpec はエージェント caller の spec の本文 text を、承認の依頼の頭を付けて、エージェントからのメッセージとしてリードに届ける。
  // 届け方は message と同じで、溜めただけなら QueuedError をそのまま投げる。本文が空なら ValidationError、リードが呼ぶと ConflictError。
  async submitSpec(caller: agent.ID, text: string, signal?: AbortSignal): Promise<void> {
    requireText(text, emptySpec);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireAgent(t, caller);
    const sender = t.agent(caller);
    const lead = task.recipient(t, caller, agent.leadName());
    const body = `［spec の承認の依頼］\n${specGuide}\n${text}`;
    await this.deps.sessions.deliver(lead.id, userMessage(this.deps, sender.name.toString(), undefined, body), signal);
  }

  // approve はリード caller の依頼で、名前のエージェントの spec を承認する。通したらエージェントに知らせ、もう承認済みなら何も届けない。
  // 承認を保存したあとで知らせが溜まっただけ(QueuedError)なら、ログに残して届けたことにする(次の起動で届く)。
  // ほかの理由で届かなくても、ログに残して成功にし、notified を偽で返す(承認はもう効いていて、送り直すと「もう承認済み」になり、
  // エージェントは知らないままになるので、リードに ws_msg で伝えさせる)。取り消されたら signal.reason を投げる。
  async approve(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<Approved> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireLead(t, caller);
    if (!(await this.deps.spawner.approve(t.id, name, signal))) return { approved: false, notified: false };
    const member = task.recipient(t, caller, name);
    try {
      await this.deps.sessions.deliver(
        member.id,
        userMessage(this.deps, timeline.fromLead, undefined, approvedNotice),
        signal,
      );
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      const where = { caller: caller.toString(), to: name.toString(), err: errorText(e) };
      // 業務上の分岐: 溜めてあれば次の起動で届く
      if (isQueued(e)) {
        console.warn("承認の知らせを届けられず、溜めました", where);
        return { approved: true, notified: true };
      }
      console.error("承認の知らせを届けられませんでした", where);
      return { approved: true, notified: false };
    }
    return { approved: true, notified: true };
  }

  // close はリード caller の依頼で、名前のエージェントを閉じる。閉じたら true、もう閉じていれば false。
  // 作業を途中で止めないよう、作業中か返事待ちなら断る(止めて閉じられるのは利用者だけ)。
  async close(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean> {
    return this.deps.spawner.closeAgent(await this.managed(caller, name, signal), false, signal);
  }

  // reopen はリード caller の依頼で、名前の閉じたエージェントを開き直す。開き直したら true、閉じていなければ false。
  async reopen(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean> {
    return this.deps.spawner.reopenAgent(await this.managed(caller, name, signal), signal);
  }

  // delete はリード caller の依頼で、名前の閉じたエージェントを消す。name が undefined なら、閉じたものを全部消す。
  // discard(変更ごと消す)は、確かめていないものまで消さないよう、名前を渡したときだけ受ける。
  async delete(
    caller: agent.ID,
    name: agent.Name | undefined,
    discard: boolean,
    signal?: AbortSignal,
  ): Promise<Deleted> {
    if (discard && name === undefined) throw new ValidationError(discardAll);
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireLead(t, caller);
    const targets = name === undefined ? task.closedAgents(t) : [task.closableNamed(t, name)];
    const ids = targets.map((a) => a.id);
    const kept = await this.deps.spawner.deleteAgents(ids, discard, signal);
    return { deleted: targets.filter((a) => !kept.some((k) => k.agent.id.equals(a.id))), kept };
  }

  // managed はリード caller のタスクの、名前のエージェントの ID を返す。
  private async managed(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<agent.ID> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    task.requireLead(t, caller);
    return task.closableNamed(t, name).id;
  }

  // list は caller と同じタスクのエージェント(リードは含めない)と、それぞれの状態を返す。
  async list(caller: agent.ID, signal?: AbortSignal): Promise<Member[]> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    return members(this.deps, t);
  }

  // sendFromUser は利用者が画面から id に書いたメッセージを送り、リードのいるタスクのエージェントなら、
  // 書いたことをリードにも知らせる(添付は名前だけ。中身はそのエージェントのもの)。
  // send が通ったあとは、知らせが溜まっただけ(QueuedError)でも記録の前に失敗しても、ログに残して成功にする。
  // 知らせは通知にすぎず、エージェントには届いているので、エラーを返すと利用者が送り直し、エージェントに二重に届くため。
  async sendFromUser(
    id: agent.ID,
    text: string,
    attachments: readonly attachment.Attachment[],
    signal?: AbortSignal,
  ): Promise<void> {
    const t = await this.deps.tasks.findByAgent(id, signal);
    const a = t.agent(id);
    await this.deps.sessions.send(id, text, attachments, signal);
    await this.copyToLead(t, a, attachment.withNames(text, attachments), signal);
  }

  // sendFromPeer はつないだ別の PC から届いた文を id に送り、受け付けたら sendFromUser と同じくリードに知らせる。
  // 知らせは待たない(リードの起動が遅いと、送った側が返事を待ちきれず、受け付けたのに「分からない」になる)。
  async sendFromPeer(id: agent.ID, m: Incoming, signal?: AbortSignal): Promise<Received> {
    const t = await this.deps.tasks.findByAgent(id, signal);
    const a = t.agent(id);
    const got = await this.deps.sessions.receive(id, m, signal);
    // copyToLead は届けられなくても投げない。エラーの文は届いた文を持ちうるので、種類だけを残す
    const kindOnly = (e: unknown) => (e instanceof Error ? e.name : typeof e);
    if (got.kind === "accepted") void this.copyToLead(t, a, m.text, signal, kindOnly, m.via);
    return got;
  }

  // rewriteFromUser は利用者が画面で書き直した発言 messageID を text に替えてやり直し、sendFromUser と同じくリードにも知らせる(引き継いだ添付は名前だけ)。
  // 消えた範囲の spec の承認の依頼を取り下げたら、古い spec を承認しないよう、それも書く。
  async rewriteFromUser(id: agent.ID, messageID: string, text: string, signal?: AbortSignal): Promise<void> {
    const t = await this.deps.tasks.findByAgent(id, signal);
    const review = await this.deps.reviews.required(t, signal);
    const { withdrawn, attachments } = await this.deps.sessions.rewrite(id, { messageID, text, review }, signal);
    const body = attachment.withNames(text, attachments);
    const lines = withdrawn ? [rewrittenHead, withdrawnNotice, body] : [rewrittenHead, body];
    await this.copyToLead(t, t.agent(id), lines.join("\n"), signal);
  }

  // copyToLead は利用者が a に書いた文の写しをリードに届ける。a がリードか、リードがいなければ何もしない。届かなくてもログに残すだけにする。
  // via は、別の PC から届いた文の写しに付ける、送った PC の名前。
  private async copyToLead(
    t: task.Task,
    a: agent.Member,
    text: string,
    signal?: AbortSignal,
    describe: (e: unknown) => string = errorText,
    via?: string,
  ): Promise<void> {
    const o = task.userCopyTo(t, a.id);
    if (o === undefined) {
      return;
    }
    try {
      const copy = userMessage(this.deps, undefined, a.name.toString(), text);
      await this.deps.sessions.deliver(o.id, { ...copy, via }, signal);
    } catch (e) {
      console.error("リードに利用者の発言を知らせられません", {
        agent: a.id.toString(),
        lead: o.id.toString(),
        err: describe(e),
      });
    }
  }

  // queueHandoff はソロから移したタスク t で、元のエージェントへの知らせと、リードへの引き継ぎを溜める(起動しない)。
  // 本体は handoff.ts。
  queueHandoff(t: task.Task, signal?: AbortSignal): Promise<void> {
    return handoffImpl.queueHandoff(this.deps, t, signal);
  }
}

// spawnKeeping は added のチェックアウトにエージェントを作る。作れず、added がこの呼び出しで足したものなら、
// 足したままだと書き足したエラー(cause に元のエラー)を投げる。もうあったリポなら元のエラーをそのまま投げる。
async function spawnKeeping(
  d: Deps,
  id: task.ID,
  added: Added,
  input: SpawnInput,
  choice: model.Choice,
  review: boolean,
  signal?: AbortSignal,
): Promise<agent.Agent> {
  const name = added.checkout.name.toString();
  try {
    return await d.spawner.spawn(id, name, input.branch, input.title, choice, review, signal);
  } catch (e) {
    if (!added.added) throw e;
    throw new Error(`${errorText(e)}\nリポジトリ ${name} はタスクに追加したままです。`, { cause: e });
  }
}

// members は t のエージェント(リードは含めない)と、それぞれの今の状態。
export function members(d: Deps, t: task.Task): Member[] {
  return t.agents.map((a) => ({ agent: a, status: d.sessions.status(a.id) }));
}

// userMessage は利用者の側(user)のメッセージの記録を、今の時刻で作る。
// from は送り手、to は利用者が書いた宛先。無ければ undefined。
export function userMessage(
  d: Deps,
  from: string | undefined,
  to: string | undefined,
  text: string,
): timeline.MessageEvent {
  return { kind: "message", role: "user", from, to, text, at: d.now() };
}

// requireText は本文が空白だけでないことを確かめる。空なら msg を理由にした ValidationError を投げる
// (空のまま届けると、宛先には「［X より］」だけが流れる)。
function requireText(text: string, msg: string): void {
  if (trimSpace(text) === "") {
    throw new ValidationError(msg);
  }
}
