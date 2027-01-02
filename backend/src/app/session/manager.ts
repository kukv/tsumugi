// エージェントのセッションの登録簿。ID からセッション(session.ts)を引いて操作を渡し、終えるときに全部止める。
import type * as activity from "../../domain/activity/activity";
import type * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import type * as command from "../../domain/command/command";
import { errorText } from "../../domain/errors";
import * as model from "../../domain/model/model";
import type * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";
import type { Deps } from "./deps";
import { Models } from "./models";
import type { RewriteInput, Rewritten } from "./rewrite";
import { type Host, type Incoming, type Received, Session } from "./session";
import { PlanUsage } from "./usage";

// Manager はエージェントのセッションを ID で持つ。
// task の Stopper を満たす。
//
// 手元の値(sessions・closing)を守る区間はどれも待たないので、Serial を使わずに同期で書く。
// セッションへ渡すときも、待たずに呼ぶ(呼んだ順に op へ積むため)。どの操作がどのロックを持つかは session.ts にある。
export class Manager {
  private readonly deps: Deps;
  private readonly sessions = new Map<string, Session>(); // キーは agent.ID の toString()
  private closing = false; // stopAll のあと。エージェントを起こさない
  private readonly host: Host;
  private readonly usages: readonly PlanUsage[]; // AI ごとに 1 つ

  constructor(deps: Deps) {
    this.deps = deps;
    this.usages = model.ais.map((ai) => new PlanUsage(ai, deps.clis[ai], deps.probes[ai]));
    this.host = {
      models: new Models(deps.models),
      isClosing: () => this.closing,
      statusOf: (id) => this.status(id),
    };
  }

  private session(id: agent.ID): Session {
    let s = this.sessions.get(id.toString());
    if (s === undefined) {
      s = new Session(this.deps, this.host, id);
      this.sessions.set(id.toString(), s);
    }
    return s;
  }

  // 以下は、エージェント 1 体への操作。説明と本体は session.ts の同じ名前のメソッドにある。
  send(id: agent.ID, text: string, attachments: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void> {
    return this.session(id).send(text, attachments, signal);
  }
  receive(id: agent.ID, m: Incoming, signal?: AbortSignal): Promise<Received> {
    return this.session(id).receive(m, signal);
  }
  hasMessage(id: agent.ID, messageID: string, signal?: AbortSignal): Promise<boolean> {
    return this.session(id).hasMessage(messageID, signal);
  }
  rewrite(id: agent.ID, input: RewriteInput, signal?: AbortSignal): Promise<Rewritten> {
    return this.session(id).rewrite(input, signal);
  }
  deliver(id: agent.ID, ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void> {
    return this.session(id).deliver(ev, signal);
  }
  enqueue(id: agent.ID, ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void> {
    return this.session(id).enqueue(ev, signal);
  }
  notify(id: agent.ID, text: string): Promise<void> {
    return this.session(id).notify(text);
  }
  exclusively<T>(id: agent.ID, fn: () => Promise<T>): Promise<T> {
    return this.session(id).exclusively(fn);
  }
  appliedModel(id: agent.ID, choice: model.Choice, signal?: AbortSignal): Promise<model.Applied | undefined> {
    return this.session(id).appliedModel(choice, signal);
  }
  commands(id: agent.ID, signal?: AbortSignal): Promise<readonly command.Command[]> {
    return this.session(id).commands(signal);
  }
  activities(id: agent.ID): readonly activity.Activity[] {
    return this.session(id).activities();
  }
  contextUsage(id: agent.ID, signal?: AbortSignal): Promise<usage.Context | undefined> {
    return this.session(id).contextUsage(signal);
  }
  refreshSandbox(id: agent.ID, signal?: AbortSignal): Promise<void> {
    return this.session(id).refreshSandbox(signal);
  }
  interrupt(id: agent.ID): Promise<void> {
    return this.session(id).interrupt();
  }
  respondPermission(id: agent.ID, requestID: string, allow: boolean, signal?: AbortSignal): Promise<void> {
    return this.session(id).respondPermission(requestID, allow, signal);
  }
  answerQuestion(
    id: agent.ID,
    requestID: string,
    answers: ReadonlyMap<string, string>,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.session(id).answerQuestion(requestID, answers, signal);
  }
  stop(id: agent.ID): Promise<void> {
    return this.session(id).stop();
  }
  retire(id: agent.ID): Promise<void> {
    return this.session(id).retire();
  }
  retireIdle(id: agent.ID): Promise<boolean> {
    return this.session(id).retireIdle();
  }
  reinstate(id: agent.ID): Promise<void> {
    return this.session(id).reinstate();
  }
  timeline(id: agent.ID, signal?: AbortSignal): Promise<readonly timeline.Item[]> {
    return this.session(id).timeline(signal);
  }

  // status は手元の状態を返す。知らない ID は stopped。
  status(id: agent.ID): agent.Status {
    return this.session(id).status;
  }

  // 起動中・作業中・対応待ちのセッションの要約を、エージェント ID ごとに返す。
  currentWorks(): ReadonlyMap<string, timeline.CurrentWork> {
    const works = new Map<string, timeline.CurrentWork>();
    for (const [id, session] of this.sessions) {
      const work = session.currentWork;
      if (work !== undefined) works.set(id, work);
    }
    return works;
  }

  // models は ai の、画面で選ぶモデルの一覧を返す。本体は models.ts。
  models(ai: model.AI, signal?: AbortSignal): Promise<readonly model.Option[]> {
    return this.host.models.list(ai, signal);
  }

  // stopAI は ai で動いている会話を並行して全部止め、終わるまで待つ。起動の途中のものは、起動を待ってから止める。
  async stopAI(ai: model.AI): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => s.stopAI(ai)));
  }

  // planUsage は AI ごとのプランの使用率を返す。一度も取れていない AI は入れない。動いているプロセスに登録順に問い合わせる。本体は usage.ts。
  // オフの AI には、問い合わせも起動もしない。
  async planUsage(signal?: AbortSignal): Promise<usage.Plans> {
    const { ai: setting } = await this.deps.settings.load(signal);
    // 待つ間に sessions が変わっても、始めたときの一覧で回す
    const sessions = [...this.sessions.values()];
    const got = await Promise.all(
      this.usages
        .filter((u) => setting[u.ai].enabled)
        .map(async (u) => ({ ai: u.ai, plan: await u.get(sessions, signal) })),
    );
    return new Map(got.flatMap(({ ai, plan }) => (plan === undefined ? [] : [[ai, plan] as const])));
  }

  // stopAll は全部のプロセスを並行して止め、全部終わるまで待つ。止められなかったものはログに残すだけで、reject しない。
  async stopAll(): Promise<void> {
    this.closing = true;
    // 走っている一時的な CLI も取り消し、止め終わるまで待つ(アプリが終わったあとに残さない)
    const probing = this.usages.map((u) => ({ ai: u.ai, done: u.close() }));
    const sessions = [...this.sessions.entries()];
    await Promise.all([
      ...sessions.map(([key, s]) =>
        s
          .stop()
          .catch((err: unknown) => console.error("エージェントを止められません", { agent: key, err: errorText(err) })),
      ),
      ...probing.map(({ ai, done }) =>
        done?.catch((err: unknown) =>
          console.error("使用率を取るための CLI を止められません", { ai, err: errorText(err) }),
        ),
      ),
    ]);
  }

  // killAll は動いているプロセスを全部、子孫ごとすぐに止める。同期で、止まるのを待たない。
  // 片づけ(stopAll)が上限の時間に当たったときに呼ぶ。そのときは op が詰まっている(stop が終わらない)前提なので、
  // Serial の決まりの例外として op も mu も取らずに proc を読む。同期で読むだけなので、最後に確定した proc が見える。
  // 起動の途中で proc がまだ入っていないものは止められない(起動はあとで stopAll が止める。アプリはもう終える)。
  killAll(): void {
    // closing は立てない。killAll は stopAll の片づけが上限に当たったときにだけ呼ぶので、closing はもう立っている
    // (一時的な CLI も新しくは起こさない)。ここで立てると、止めたあとに起動し直す使い方を断ってしまう。
    for (const u of this.usages) u.kill();
    // kill は投げない決まりだが、1 つが投げても残りを止める
    for (const [key, s] of this.sessions) {
      try {
        s.kill();
      } catch (err) {
        console.error("エージェントを止められません", { agent: key, err: errorText(err) });
      }
    }
  }
}
