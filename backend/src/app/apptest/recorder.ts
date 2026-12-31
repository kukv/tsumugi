// app のユースケースのテストで使う、発行先のフェイク。
// テストを持たない補助。テストのファイルからだけ import する。
import type { Event, Publisher } from "../events";

type Waiter = {
  readonly pred: (e: Event) => boolean;
  readonly resolve: (e: Event) => void;
  readonly reject: (err: unknown) => void;
};

// Recorder は Publisher のフェイク。受け取ったイベントを順に持つ。
export class Recorder implements Publisher {
  private readonly received: Event[] = [];
  private waiters: Waiter[] = [];

  publish(e: Event): void {
    this.received.push(e);
    // pred が投げたら、その待ちだけを投げて終わらせる(発行した側には投げない)
    const settled: (() => void)[] = [];
    this.waiters = this.waiters.filter((w) => {
      try {
        if (!w.pred(e)) return true;
        settled.push(() => w.resolve(e));
      } catch (err) {
        settled.push(() => w.reject(err));
      }
      return false;
    });
    for (const done of settled) {
      done();
    }
  }

  // ここまでに受け取ったイベントを忘れる。
  clear(): void {
    this.received.length = 0;
  }

  // 受け取ったイベントを受け取った順に返す。
  events(): Event[] {
    return [...this.received];
  }

  // pred に合う最初のイベント(もう受け取ったものを含む)を返す。投げっぱなしの仕事の終わりを待つのに使う。
  // timeoutMs までに来なければ、それまでに受け取ったイベントの種類を添えて投げる。pred が投げたら、それを投げる。
  waitFor<E extends Event>(pred: (e: Event) => e is E, timeoutMs: number): Promise<E>;
  waitFor(pred: (e: Event) => boolean, timeoutMs: number): Promise<Event>;
  waitFor(pred: (e: Event) => boolean, timeoutMs: number): Promise<Event> {
    let found: Event | undefined;
    try {
      found = this.received.find(pred);
    } catch (err) {
      return Promise.reject(err);
    }
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        pred,
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((o) => o !== w);
        const got = this.received.map((e) => e.type).join(", ");
        reject(new Error(`${timeoutMs} ミリ秒待っても、条件に合うイベントが届きませんでした(届いたもの: ${got})`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }
}
