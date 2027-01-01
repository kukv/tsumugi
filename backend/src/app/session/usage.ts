// プランの使用率。
import type * as model from "../../domain/model/model";
import type * as usage from "../../domain/usage/usage";
import type { Adapter, Process, StartOptions } from "./cli";

// Runnable は、動いていればプロセスを返すもの(Session)。
type Runnable = { running(): Promise<Process | undefined> };

// PlanUsage は AI 1 つのプランの使用率を問い合わせ、最後に取れた値を持ち続ける。
// 手元の値(last・probing・closed)を守る区間はどれも待たないので、Serial を使わずに同期で書く。
export class PlanUsage {
  private readonly ai: model.AI;
  private readonly cli: Adapter; // ai のもの
  private readonly probe: StartOptions; // 使用率を取るためだけに claude を起動する指定
  private last: usage.Plan | undefined; // 最後に取れたプランの使用率。取れなくなっても持ち続ける
  private probing: Promise<usage.Plan | undefined> | undefined; // 走っている一時的な claude での問い合わせ。終われば消す
  private readonly probeAbort = new AbortController(); // close と kill で、走っている一時的な claude を取り消す
  private closed = false; // close のあと。一時的な claude を起こさない

  constructor(ai: model.AI, cli: Adapter, probe: StartOptions) {
    this.ai = ai;
    this.cli = cli;
    this.probe = probe;
  }

  // get はプランの使用率を返す。agents のうち動いている、この AI のプロセスに順に 1 つずつ問い合わせ、最初に取れた値を返す。
  // 動いているものが 1 つも無ければ、使用率を取るためだけに claude を一時的に起動して問い合わせる。
  // 動いているものが全部断ったときは起こさない(API キーの契約などで、一時的な claude に聞いても同じ答えになる)。
  // 覚えるのは、覚えている値より新しく取った値だけ(並べて呼んだとき、遅れて返った古い値で上書きしない)。
  // 取れなければ、最後に取れた値を返す。一度も取れていなければ undefined。
  // 問い合わせは mu の外で待つ(ターンの途中の記録の保存と取り合わないように)。
  async get(agents: readonly Runnable[], signal?: AbortSignal): Promise<usage.Plan | undefined> {
    let asked = false;
    for (const e of agents) {
      signal?.throwIfAborted();
      const p = await e.running();
      if (p?.ai !== this.ai) continue;
      asked = true;
      const got = await p.planUsage();
      if (got !== undefined) return this.remember(got);
    }
    if (asked) return this.last;
    signal?.throwIfAborted();
    const got = await this.probePlan();
    if (got !== undefined) return this.remember(got);
    return this.last;
  }

  // close は走っている一時的な claude を取り消し、以後は起こさない。止め終わりを待つ Promise を返す(走っていなければ undefined)。
  close(): Promise<unknown> | undefined {
    this.closed = true;
    this.probeAbort.abort();
    return this.probing;
  }

  // kill は走っている一時的な claude を取り消す。取り消すと adapter が同期で子孫ごと止める(止まるのは待たない)。
  kill(): void {
    this.probeAbort.abort();
  }

  // remember は取れた値が覚えている値より新しいときだけ覚え、取れた値を返す。
  private remember(plan: usage.Plan): usage.Plan {
    if (this.last === undefined || plan.isNewerThan(this.last)) this.last = plan;
    return plan;
  }

  // probePlan は一時的な claude で使用率を問い合わせる。走っている問い合わせがあれば、その結果を分け合う(claude は 1 つだけ)。
  // 問い合わせは呼び出し元の間で分け合うので、ひとりの取り消しを伝えない。渡すのは close と kill で取り消す probeAbort だけ。
  // 終える途中(close のあと)は claude を起こさず、undefined。取り消した問い合わせも投げずに undefined。
  private probePlan(): Promise<usage.Plan | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    if (this.probing === undefined) {
      const signal = this.probeAbort.signal;
      this.probing = this.cli
        .planUsage(this.probe, signal)
        .catch((err: unknown): usage.Plan | undefined => {
          if (signal.aborted) return undefined;
          throw err;
        })
        .finally(() => {
          this.probing = undefined;
        });
    }
    return this.probing;
  }
}
