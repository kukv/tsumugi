// app のユースケースのテストで使う、発行先のフェイク(Go の internal/app/apptest に当たる)。
// テストを持たない補助。テストのファイルからだけ import する。
import type { Event, Publisher } from "../events";

type Waiter = {
  readonly pred: (e: Event) => boolean;
  readonly resolve: (e: Event) => void;
};

// Recorder は Publisher のフェイク。受け取ったイベントを順に持つ。
export class Recorder implements Publisher {
  private readonly received: Event[] = [];
  private waiters: Waiter[] = [];

  publish(e: Event): void {
    this.received.push(e);
    const matched = this.waiters.filter((w) => w.pred(e));
    this.waiters = this.waiters.filter((w) => !matched.includes(w));
    for (const w of matched) {
      w.resolve(e);
    }
  }

  // 受け取ったイベントを受け取った順に返す。
  events(): Event[] {
    return [...this.received];
  }

  // pred に合う最初のイベント(もう受け取ったものを含む)を返す。投げっぱなしの仕事の終わりを待つのに使う。
  // timeoutMs までに来なければ、それまでに受け取ったイベントの種類を添えて投げる。
  waitFor<E extends Event>(pred: (e: Event) => e is E, timeoutMs: number): Promise<E>;
  waitFor(pred: (e: Event) => boolean, timeoutMs: number): Promise<Event>;
  waitFor(pred: (e: Event) => boolean, timeoutMs: number): Promise<Event> {
    const found = this.received.find(pred);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        pred,
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e);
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
