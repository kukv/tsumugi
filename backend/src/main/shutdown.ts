// アプリの終わり方。
// Electrobun の before-quit は同期で流れて片づけを待てないので、
// 1 回目は止めて片づけを走らせ、終わったら印を立てて改めて終える。
import { errorText } from "../domain/errors";

// shutdownTimeoutMs は片づけ全体の上限。エージェントの停止(1 体 5 秒で kill)が詰まっても、アプリは終える。
const shutdownTimeoutMs = 10_000;

// Steps は片づけ。この順で流す。
// stopRemote は別の PC との接続と待ち受けを止める(いちばん先に切る)。
// stopAll はエージェントを全部止める(止めているあいだも状態を発行するので、見張りと送り先はまだ外さない)。
// settleRemote は stopRemote のあとに残ったリモート接続の仕事を待つ(エージェントの停止を待たせないよう、stopAll のあと)。
// closeWatcher は返事待ちの見張りを止める。disconnect はイベントの送り先を外す。
// killAll は片づけが上限に当たったときだけ呼ぶ。残ったエージェントを子孫ごと同期で止める(このあとすぐ終えるので待てない)。
export type Steps = {
  readonly stopRemote: () => void;
  readonly stopAll: () => Promise<void>;
  readonly settleRemote: () => Promise<void>;
  readonly closeWatcher: () => Promise<void>;
  readonly disconnect: () => void;
  readonly killAll: () => void;
};

// Shutdown は片づけを一度だけ、上限つきで流す。
export class Shutdown {
  private readonly steps: Steps;
  private readonly timeoutMs: number;
  private running: Promise<void> | undefined; // run を呼ぶまで無い

  constructor(steps: Steps, timeoutMs = shutdownTimeoutMs) {
    this.steps = steps;
    this.timeoutMs = timeoutMs;
  }

  // started は片づけを始めたか。始めたあとは画面からの要求を受けない(rpc.ts)。
  get started(): boolean {
    return this.running !== undefined;
  }

  // run は片づけを流す。2 度目からは 1 度目と同じ Promise を返す。reject しない。
  run(): Promise<void> {
    this.running ??= this.bounded();
    return this.running;
  }

  private async bounded(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), this.timeoutMs);
    });
    const late = await Promise.race([this.all().then(() => false), timedOut]);
    clearTimeout(timer);
    if (late) {
      console.warn("片づけが上限の時間までに終わらないまま終了します", { timeoutMs: this.timeoutMs });
      try {
        this.steps.killAll();
      } catch (e) {
        console.error("残ったエージェントを止められません", { err: errorText(e) });
      }
    }
  }

  // all は片づけを順に流す。1 つが投げても残りを流す。
  private async all(): Promise<void> {
    const s = this.steps;
    for (const [what, step] of [
      ["リモート接続を止められません", async () => s.stopRemote()],
      ["エージェントを止められません", s.stopAll],
      ["リモート接続の後始末ができません", s.settleRemote],
      ["返事待ちの見張りを止められません", s.closeWatcher],
      ["イベントの送り先を外せません", async () => s.disconnect()],
    ] as const) {
      try {
        await step();
      } catch (e) {
        console.error(what, { err: errorText(e) });
      }
    }
  }
}

// BeforeQuitEvent は Electrobun の before-quit のうち、使う分。response に allow: false を入れると終わるのを止める。
export type BeforeQuitEvent = { response: { allow: boolean } | undefined };

// QuitEvents は Electrobun の events のうち、使う分。
export interface QuitEvents {
  on(name: "before-quit", handler: (e: BeforeQuitEvent) => void): void;
}

// bindQuit は before-quit を受け、1 回目は止めて片づけを走らせ、終わったら quit で改めて終える。
// 片づけの途中の終わりの操作も止める(片づけは 1 回だけ)。片づけが済んだあとの before-quit は止めない。
export function bindQuit(events: QuitEvents, quit: () => void, shutdown: Shutdown): void {
  let done = false;
  events.on("before-quit", (e) => {
    if (done) return;
    e.response = { allow: false };
    if (shutdown.started) return;
    void shutdown.run().then(() => {
      done = true;
      try {
        // quit は before-quit をもう一度流す。ほかの受け手が止めると false を返して終わらない。
        // そのときは片づけ済みのまま動き続け、次の終わりの操作では止めずに終える(片づけは流し直さない)
        quit();
      } catch (err) {
        console.error("アプリを終えられません", { err: errorText(err) });
      }
    });
  });
}
