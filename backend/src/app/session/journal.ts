// エージェント 1 体の記録と状態。保存してから発行する順を、ここで守る。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { Serial } from "../internal/serial";
import type { Deps } from "./deps";

// Journal はエージェント 1 体の記録の保存と発行、状態の変更と発行、タスクの中の自分の読み書きをする。
// mu はこのエージェントの部品(Runner・Session など)が共有する。何を守るかと取る順は session.ts のコメントに書く。
export class Journal {
  readonly id: agent.ID;
  readonly mu = new Serial();
  private current: agent.Status = "stopped";
  private progress: timeline.Progress = timeline.noProgress;
  private readonly deps: Deps;

  constructor(deps: Deps, id: agent.ID) {
    this.deps = deps;
    this.id = id;
  }

  get status(): agent.Status {
    return this.current;
  }

  get currentWork(): timeline.CurrentWork {
    return timeline.describe(this.progress);
  }

  async find(signal?: AbortSignal): Promise<{ t: task.Task; a: agent.Member }> {
    const t = await this.deps.agents.findByAgent(this.id, signal);
    return { t, a: t.agent(this.id) };
  }

  // updateAgent は保存してあるエージェントを読み直し、fn を当てて書き込む。
  // 同じタスクの別のエージェントの pump や ws_spawn も同時にタスクを書くので、読み直しと書き込みを update の中で行う。
  async updateAgent(fn: (a: agent.Member) => agent.Member, signal?: AbortSignal): Promise<void> {
    const t = await this.deps.agents.findByAgent(this.id, signal);
    await this.deps.agents.update(t.id, (cur) => cur.replaceAgent(fn(cur.agent(this.id))), signal);
  }

  // record は mu を取って recordLocked を呼ぶ。op を持って呼ぶ。
  record(ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    return this.mu.run(() => this.recordLocked(ev, signal));
  }

  // recordLocked は記録を保存し、成功したら発行する。mu を持って呼ぶ(mu.run は呼ばない)。
  async recordLocked(ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    await this.deps.timeline.append(this.id, ev, signal);
    this.publishLocked(ev);
  }

  // publishLocked は保存した記録で作業の要約を更新してから発行する。mu を持って呼ぶ。
  // 保存と発行のあいだに待ちを出し入れする Runner の handle だけが、recordLocked を使わずに直に呼ぶ。
  publishLocked(ev: timeline.Event): void {
    this.progress = timeline.advance(this.progress, ev);
    this.deps.publisher.publish({ type: "AgentEventAppended", agent: this.id, event: ev });
  }

  // recordAll は mu を取り、evs を 1 回の書き込みで保存し、成功したら順に発行する。op を持って呼ぶ(rewrite.ts)。
  recordAll(evs: readonly timeline.Event[], signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      await this.deps.timeline.appendAll(this.id, evs, signal);
      for (const ev of evs) this.publishLocked(ev);
    });
  }

  // setStatusLocked は状態を変え、変わったら発行する。mu を持って呼ぶ(発行の順を状態の順とそろえるため。mu.run は呼ばない)。
  setStatusLocked(st: agent.Status): void {
    if (st === this.current) return;
    this.current = st;
    if (st === "stopped") this.progress = timeline.noProgress;
    this.deps.publisher.publish({ type: "AgentStatusChanged", agent: this.id, status: st });
  }
}
