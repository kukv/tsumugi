// 返事を待っている許可確認を見張り、通知とバッジをいつ出していつ消すかを決める。
import * as agent from "../../domain/agent/agent";
import { errorText } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type { Event, Publisher } from "../events";

// closeTimeoutMs は close が見張りの終わりを待つ上限の既定。テストは Deps で短くする。
export const closeTimeoutMs = 1000;

// Request は返事を待っている許可確認の指し方。
export type Request = {
  readonly task: task.ID;
  readonly agent: agent.ID;
  readonly requestID: string;
};

// Notice は 1 件の通知。
export type Notice = {
  readonly request: Request;
  readonly title: string;
  readonly body: string;
};

// Notifier は通知を出す先。どちらも時間がかかってよい。
export interface Notifier {
  notify(n: Notice): Promise<void>;
  // withdraw は出した通知を消す。
  withdraw(r: Request): Promise<void>;
}

// Badge はアプリのアイコンに付ける件数。
export interface Badge {
  setCount(n: number): Promise<void>; // 0 なら消す
}

// Tasks はエージェントのいるタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

export type Deps = {
  readonly tasks: Tasks;
  readonly notifier: Notifier;
  readonly badge: Badge;
  readonly focused: () => boolean; // アプリの窓が前面か
  readonly closeTimeoutMs?: number; // close が待つ上限。省けば closeTimeoutMs
};

// Ask は返事を待っている許可確認。同じ ID の確認が出直しても別の確認として扱えるよう、オブジェクトの同一性で見分ける。
type Ask = {
  readonly agent: agent.ID;
  readonly event: timeline.PermissionRequestEvent;
};

function is(a: Ask, id: agent.ID, requestID: string): boolean {
  return a.agent.equals(id) && a.event.requestID === requestID;
}

// Handled は見張りが扱い終えた確認。
type Handled = {
  readonly ask: Ask;
  // notify を呼んだ(エラーでも)ときの指し方。見ていたときと、タスクが分からなかったときは undefined
  readonly notified: Request | undefined;
};

// Watcher は Publisher として記録を受け、返事待ちの一覧を持つ。
//
// publish は session.Manager がエージェントごとの順番待ちの中で呼ぶので、一覧を変えて合図するだけで待たない。
// 1 つの投げっぱなしの仕事(run)が、いまの一覧と知らせ済みの一覧の差から、バッジを変え、通知を消し、通知を出す。
// Deps の呼び出しは待たされうるので、必ずその仕事から呼ぶ。
// 見張りの状態を守る区間はどれも待たないので、Serial を使わずに同期で書く。
export class Watcher implements Publisher {
  private readonly d: Deps;

  // 合図は 1 つだけ持つ。run は毎回いまの一覧の全体を見るので、溜まった合図は 1 つにまとめてよい
  private woken = false;
  private wakeUp: (() => void) | undefined; // run が合図を待っているあいだだけある
  private done: Promise<void> = Promise.resolve();

  private asks: Ask[] = []; // 届いた順
  private viewing: agent.ID | undefined;
  private cancel: AbortController | undefined; // start するまで無い
  private closed = false;

  // ここから下は run だけが触る
  private count = 0;
  private handled: Handled[] = [];

  constructor(d: Deps) {
    this.d = d;
  }

  // publish は返事待ちの一覧を直して、すぐに戻る。
  publish(e: Event): void {
    switch (e.type) {
      case "AgentEventAppended":
        if (e.event.kind === "permission_request") {
          this.add(e.agent, e.event);
        } else if (e.event.kind === "permission_resolved") {
          const { requestID } = e.event;
          this.drop((a) => is(a, e.agent, requestID));
        }
        break;
      case "AgentStatusChanged":
        // 返事の保存に失敗すると permission_resolved は届かない。止まったエージェントの確認にはもう答えられないので、まとめて外す
        if (!agent.isRunning(e.status)) {
          this.drop((a) => a.agent.equals(e.agent));
        }
        break;
      case "AgentActivitiesChanged":
      case "TaskChanged":
      case "TaskListChanged":
      case "RemoteChanged":
      case "RemoteTasksChanged":
      case "RemoteTimelineChanged":
        break;
      default:
        e satisfies never;
    }
  }

  private add(id: agent.ID, ev: timeline.PermissionRequestEvent): void {
    if (this.asks.some((a) => is(a, id, ev.requestID))) {
      return;
    }
    this.asks.push({ agent: id, event: ev });
    this.signal();
  }

  private drop(match: (a: Ask) => boolean): void {
    this.asks = this.asks.filter((a) => !match(a));
    this.signal();
  }

  private signal(): void {
    const wake = this.wakeUp;
    if (wake !== undefined) {
      wake();
      return;
    }
    this.woken = true;
  }

  // 合図か取り消しを待つ。
  private waitWake(signal: AbortSignal): Promise<void> {
    // step を待つあいだに取り消されていたら、abort はもう起きないので、待たずに抜ける
    if (signal.aborted) {
      return Promise.resolve();
    }
    if (this.woken) {
      this.woken = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        signal.removeEventListener("abort", done);
        this.wakeUp = undefined;
        resolve();
      };
      this.wakeUp = done;
      signal.addEventListener("abort", done, { once: true });
    });
  }

  // setViewing は画面が出している会話を伝える。undefined なら、どの会話も出していない。
  setViewing(id: agent.ID, ok: boolean): void {
    this.viewing = ok ? id : undefined;
  }

  // start は差を反映する仕事を立てる。2 度目からと、close のあとは何もしない。
  start(): void {
    if (this.closed || this.cancel !== undefined) {
      return;
    }
    const ac = new AbortController();
    this.cancel = ac;
    // run は投げないつもりだが、Deps が思わぬところで投げても、捕まえ損ねた rejection を残さない
    this.done = this.run(ac.signal).catch((e) =>
      console.error("返事待ちの見張りが止まりました", { err: errorText(e) }),
    );
  }

  // close は見張りを止め、上限(Deps の closeTimeoutMs)まで終わるのを待つ。start の前でも、何度呼んでもよい。
  // 終了時に呼び、バッジの設定はメインスレッドを待って詰まることがあるので、待ち続けない。
  async close(): Promise<void> {
    this.closed = true;
    const cancel = this.cancel;
    if (cancel === undefined) {
      return;
    }
    cancel.abort();
    // 待ちの上限で、時刻による判定ではないので setTimeout を使う。先に終われば止める
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), this.d.closeTimeoutMs ?? closeTimeoutMs);
    });
    const late = await Promise.race([this.done.then(() => false), timedOut]);
    clearTimeout(timer);
    if (late) {
      console.warn("返事待ちの見張りが止まらないまま終了します");
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (await this.step(signal)) {
        continue;
      }
      await this.waitWake(signal);
    }
  }

  // step はいまの一覧と知らせ済みの一覧の差を 1 つだけ反映する。差がなければ false。
  // 通知を 1 件出すのに数秒かかることがあるので、1 つ反映するごとに一覧を見直し、そのあいだに片づいた確認を知らせない。
  private async step(signal: AbortSignal): Promise<boolean> {
    const asks = [...this.asks];

    // 時間のかかる通知より、バッジを先に合わせる。失敗しても、件数が次に変わるまで繰り返さない
    const n = asks.length;
    if (n !== this.count) {
      this.count = n;
      try {
        await this.d.badge.setCount(n);
      } catch (e) {
        console.error("返事待ちの件数をバッジに出せません", { count: n, err: errorText(e) });
      }
      return true;
    }
    const i = this.handled.findIndex((h) => !asks.includes(h.ask));
    const gone = this.handled[i];
    if (gone !== undefined) {
      this.handled.splice(i, 1);
      if (gone.notified !== undefined) {
        try {
          await this.d.notifier.withdraw(gone.notified);
        } catch (e) {
          console.error("返事待ちの通知を消せません", {
            agent: gone.notified.agent.toString(),
            err: errorText(e),
          });
        }
      }
      return true;
    }
    // 届いた順に扱い、消えた確認は上で除いたので、handled は asks の先頭からの並びと同じ
    const next = asks[this.handled.length];
    if (next !== undefined) {
      this.handled.push(await this.handle(signal, next));
      return true;
    }
    return false;
  }

  // handle は新しい確認を通知する。見ている会話の確認と、通知に失敗した確認も、扱い終えたことにして繰り返さない。
  private async handle(signal: AbortSignal, a: Ask): Promise<Handled> {
    const h: Handled = { ask: a, notified: undefined };
    if (this.isSeen(a.agent)) {
      return h;
    }
    let n: Notice;
    try {
      n = await this.notice(signal, a);
    } catch (e) {
      console.error("返事待ちのエージェントのタスクが分からないので通知しません", {
        agent: a.agent.toString(),
        err: errorText(e),
      });
      return h;
    }
    // 上で待っているあいだに close されていたら出さない。終了時に通知を全部消したあとで、また出てしまうため
    if (signal.aborted) {
      return h;
    }
    // 時間切れなどのエラーでも通知は出ていることがあるので、結果によらず、片づいたら消す
    try {
      await this.d.notifier.notify(n);
    } catch (e) {
      console.error("返事待ちを通知できません", { agent: a.agent.toString(), err: errorText(e) });
    }
    return { ask: a, notified: n.request };
  }

  // isSeen は利用者が今まさにその会話を見ているか(会話を選んでいて、窓が前面にある)を返す。
  private isSeen(id: agent.ID): boolean {
    const selected = this.viewing !== undefined && this.viewing.equals(id);
    return selected && this.d.focused();
  }

  private async notice(signal: AbortSignal, a: Ask): Promise<Notice> {
    const t = await this.d.tasks.findByAgent(a.agent, signal);
    const ag = t.agent(a.agent);
    const name = ag.role === "lead" ? "リード" : ag.displayName();
    return {
      request: { task: t.id, agent: a.agent, requestID: a.event.requestID },
      title: t.displayName() + " / " + name,
      body: timeline.askText(a.event.toolName, a.event.input),
    };
  }
}
