// app/attention のテスト用のフェイク(Go の internal/app/attention/attentiontest に当たる)。
// テストを持たない補助。テストのファイルからだけ import する。Tasks は tasktest の Repository を使う。
// err と block はテストの準備で入れるだけで、呼び出しと並べて書き換えない。
import type { Badge as AttentionBadge, Notice, Notifier as AttentionNotifier, Request } from "../watcher";

// Call は Notifier と Badge への 1 回の呼び出し。呼ばれた順を見るため、両方で 1 つの列に積む。
export type Call =
  | { readonly method: "Notify"; readonly notice: Notice }
  | { readonly method: "Withdraw"; readonly request: Request }
  | { readonly method: "SetCount"; readonly count: number };

type Waiter = {
  readonly n: number;
  readonly resolve: () => void;
};

// Log は Notifier と Badge が共有する呼び出しの記録。
export class Log {
  private readonly calls: Call[] = [];
  private waiters: Waiter[] = [];

  add(c: Call): void {
    this.calls.push(c);
    const ready = this.waiters.filter((w) => this.calls.length >= w.n);
    this.waiters = this.waiters.filter((w) => this.calls.length < w.n);
    for (const w of ready) {
      w.resolve();
    }
  }

  // 呼び出しを呼ばれた順に返す。
  all(): Call[] {
    return [...this.calls];
  }

  // 呼び出しが n 回(もう呼ばれた分を含む)に届くまで待つ。投げっぱなしの仕事の進みを待つのに使う。
  // timeoutMs までに届かなければ、それまでの呼び出しを添えて投げる。
  waitFor(n: number, timeoutMs: number): Promise<void> {
    if (this.calls.length >= n) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        n,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((o) => o !== w);
        const got = this.calls.map((c) => c.method).join(", ");
        reject(new Error(`${timeoutMs} ミリ秒待っても、呼び出しが ${n} 回に届きませんでした(届いたもの: ${got})`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }
}

// Notifier は watcher の Notifier のフェイク。呼び出しを記録し、notify は err を投げる。
// block があれば、notify は記録したあと、block が決まるまで戻らない。
export class Notifier implements AttentionNotifier {
  readonly log: Log;
  err: unknown;
  block: Promise<void> | undefined;

  constructor(log: Log) {
    this.log = log;
  }

  async notify(notice: Notice): Promise<void> {
    this.log.add({ method: "Notify", notice });
    if (this.block !== undefined) await this.block;
    if (this.err !== undefined) throw this.err;
  }

  async withdraw(request: Request): Promise<void> {
    this.log.add({ method: "Withdraw", request });
  }
}

// Badge は watcher の Badge のフェイク。呼び出しを記録する。
// block があれば、setCount は記録したあと、block が決まるまで戻らない。
export class Badge implements AttentionBadge {
  readonly log: Log;
  block: Promise<void> | undefined;

  constructor(log: Log) {
    this.log = log;
  }

  async setCount(count: number): Promise<void> {
    this.log.add({ method: "SetCount", count });
    if (this.block !== undefined) await this.block;
  }
}
