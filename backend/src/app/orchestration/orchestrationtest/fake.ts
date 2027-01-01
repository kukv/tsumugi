// app/orchestration のテスト用のフェイク。
// テストを持たない補助。テストのファイルからだけ import する。Tasks は tasktest の Repository を使う。
// Spawner の agent・added・err・addErr・checkErr、Sessions と Timeline の値はテストの準備で入れる。
import * as agent from "../../../domain/agent/agent";
import type * as attachment from "../../../domain/attachment/attachment";
import type * as branch from "../../../domain/branch/branch";
import type * as model from "../../../domain/model/model";
import type * as task from "../../../domain/task/task";
import type * as timeline from "../../../domain/timeline/timeline";
import type * as usage from "../../../domain/usage/usage";
import type { RewriteInput, Rewritten } from "../../session/rewrite";
import type { Incoming, Received } from "../../session/session";
import type {
  Added,
  Sessions as OrchestrationSessions,
  Spawner as OrchestrationSpawner,
  Timeline as OrchestrationTimeline,
} from "../service";

// Call は Spawner と Sessions への 1 回の呼び出し。呼ばれた順を見るため、両方で 1 つの列に積む。
// 使わないフィールドは持たない。
export type Call = {
  readonly method:
    | "RequireSpawnable"
    | "Add"
    | "Spawn"
    | "CutBranch"
    | "DeleteAgent"
    | "CutLeadBranch"
    | "Approve"
    | "CloseAgent"
    | "ReopenAgent"
    | "Deliver"
    | "Enqueue"
    | "Send"
    | "Receive"
    | "Rewrite"
    | "RefreshSandbox"
    | "Notify";
  readonly task?: task.ID;
  readonly ref?: string;
  readonly branch?: branch.Name;
  readonly agent?: agent.ID;
  readonly worktree?: agent.Name;
  readonly event?: timeline.MessageEvent;
  readonly text?: string;
  readonly messageID?: string;
  readonly attachments?: readonly attachment.Attachment[];
  readonly title?: agent.Title;
  readonly choice?: model.Choice;
  readonly review?: boolean;
  // 渡された signal(渡されなければ積まない)。
  readonly signal?: AbortSignal;
};

// Log は Spawner と Sessions が共有する呼び出しの記録。
export class Log {
  private readonly list: Call[] = [];

  add(c: Call): void {
    this.list.push(c);
  }

  // calls は呼び出しを呼ばれた順に返す。
  calls(): Call[] {
    return [...this.list];
  }

  // methods は呼び出しのメソッド名を呼ばれた順に返す。
  methods(): string[] {
    return this.list.map((c) => c.method);
  }
}

// Spawner は orchestration の Spawner のフェイク。spawn は agent、cutBranch と cutLeadBranch は渡された名前を返すか、err を投げる。
// requireSpawnable は checkErr を投げるか、何もしない。add は added を返すか、addErr を投げる(base は Call の branch に積む)。
// approve は approved を返すか、err を投げる(名前は Call の worktree に積む)。
// closeAgent と reopenAgent は changed を返すか、err を投げる(busyToo は Call の review に積む)。
// deleteAgents は kept を返すか、err を投げる(1 体ごとに Call を積み、discard は review に積む)。
export class Spawner implements OrchestrationSpawner {
  private readonly log: Log;
  agent: agent.Agent | undefined;
  err: unknown;
  added: Added | undefined;
  addErr: unknown;
  checkErr: unknown;
  approved = true;
  changed = true;
  kept: readonly task.Remains[] = [];

  constructor(log: Log) {
    this.log = log;
  }

  async requireSpawnable(id: task.ID, ref: string, proposed: branch.Name): Promise<void> {
    this.log.add({ method: "RequireSpawnable", task: id, ref, branch: proposed });
    if (this.checkErr !== undefined) throw this.checkErr;
  }

  async add(id: task.ID, ref: string, base: branch.Name): Promise<Added> {
    this.log.add({ method: "Add", task: id, ref, branch: base });
    if (this.addErr !== undefined) throw this.addErr;
    if (this.added === undefined) throw new Error("Spawner.added を入れていません");
    return this.added;
  }

  async spawn(
    id: task.ID,
    ref: string,
    proposed: branch.Name,
    title: agent.Title,
    choice: model.Choice,
    review: boolean,
  ): Promise<agent.Agent> {
    this.log.add({ method: "Spawn", task: id, ref, branch: proposed, title, choice, review });
    if (this.err !== undefined) throw this.err;
    if (this.agent === undefined) throw new Error("Spawner.agent を入れていません");
    return this.agent;
  }

  async cutBranch(id: task.ID, caller: agent.ID, proposed: branch.Name): Promise<branch.Name> {
    this.log.add({ method: "CutBranch", task: id, agent: caller, branch: proposed });
    if (this.err !== undefined) throw this.err;
    return proposed;
  }

  async approve(id: task.ID, name: agent.Name): Promise<boolean> {
    this.log.add({ method: "Approve", task: id, worktree: name });
    if (this.err !== undefined) throw this.err;
    return this.approved;
  }

  async closeAgent(id: agent.ID, busyToo: boolean): Promise<boolean> {
    this.log.add({ method: "CloseAgent", agent: id, review: busyToo });
    if (this.err !== undefined) throw this.err;
    return this.changed;
  }

  async reopenAgent(id: agent.ID): Promise<boolean> {
    this.log.add({ method: "ReopenAgent", agent: id });
    if (this.err !== undefined) throw this.err;
    return this.changed;
  }

  async deleteAgents(ids: readonly agent.ID[], discard: boolean): Promise<readonly task.Remains[]> {
    for (const id of ids) this.log.add({ method: "DeleteAgent", agent: id, review: discard });
    if (this.err !== undefined) throw this.err;
    return this.kept;
  }

  async cutLeadBranch(id: task.ID, worktree: agent.Name, proposed: branch.Name): Promise<branch.Name> {
    this.log.add({ method: "CutLeadBranch", task: id, worktree, branch: proposed });
    if (this.err !== undefined) throw this.err;
    return proposed;
  }
}

// Sessions は orchestration の Sessions のフェイク。deliverErr / enqueueErr / sendErr / rewriteErr を投げ、statuses の状態を返す(なければ stopped)。
// planUsage は plans を返し、notify は notifyErr があれば投げる。
// deliverErrs に宛先(agent.ID の toString())があれば、deliver はその宛先には deliverErr の代わりにそれを使う
// (undefined も入れられ、そのときは投げない)。
export class Sessions implements OrchestrationSessions {
  private readonly log: Log;
  deliverErr: unknown;
  deliverErrs = new Map<string, unknown>();
  enqueueErr: unknown;
  sendErr: unknown;
  rewriteErr: unknown;
  notifyErr: unknown;
  plans: () => Promise<usage.Plans> = async () => new Map();
  withdrawn = false;
  kept: readonly attachment.Attachment[] = []; // rewrite が引き継いだ添付
  statuses = new Map<string, agent.Status>();
  receiveErr: unknown;
  received: Received = { kind: "accepted" };
  // 決まるまで deliver を返さない
  deliverGate: Promise<void> | undefined;

  constructor(log: Log) {
    this.log = log;
  }

  async deliver(id: agent.ID, ev: timeline.MessageEvent): Promise<void> {
    this.log.add({ method: "Deliver", agent: id, event: ev });
    await this.deliverGate;
    const err = this.deliverErrs.has(id.toString()) ? this.deliverErrs.get(id.toString()) : this.deliverErr;
    if (err !== undefined) throw err;
  }

  async enqueue(id: agent.ID, ev: timeline.MessageEvent): Promise<void> {
    this.log.add({ method: "Enqueue", agent: id, event: ev });
    if (this.enqueueErr !== undefined) throw this.enqueueErr;
  }

  async send(id: agent.ID, text: string, attachments: readonly attachment.Attachment[]): Promise<void> {
    this.log.add({ method: "Send", agent: id, text, attachments });
    if (this.sendErr !== undefined) throw this.sendErr;
  }

  // receive は received を返すか、receiveErr を投げる。
  async receive(id: agent.ID, m: Incoming): Promise<Received> {
    this.log.add({ method: "Receive", agent: id, text: m.text });
    if (this.receiveErr !== undefined) throw this.receiveErr;
    return this.received;
  }

  // rewrite は withdrawn と kept を返すか、rewriteErr を投げる。
  async rewrite(id: agent.ID, input: RewriteInput): Promise<Rewritten> {
    this.log.add({ method: "Rewrite", agent: id, ...input });
    if (this.rewriteErr !== undefined) throw this.rewriteErr;
    return { withdrawn: this.withdrawn, attachments: this.kept };
  }

  status(id: agent.ID): agent.Status {
    return this.statuses.get(id.toString()) ?? "stopped";
  }

  async notify(id: agent.ID, text: string): Promise<void> {
    this.log.add({ method: "Notify", agent: id, text });
    if (this.notifyErr !== undefined) throw this.notifyErr;
  }

  planUsage(): Promise<usage.Plans> {
    return this.plans();
  }

  async refreshSandbox(id: agent.ID, signal?: AbortSignal): Promise<void> {
    this.log.add({ method: "RefreshSandbox", agent: id, ...(signal === undefined ? {} : { signal }) });
  }
}

// Timeline は orchestration の Timeline のフェイク。events の記録(キーは agent.ID の toString())を返すか、err を投げる。
export class Timeline implements OrchestrationTimeline {
  events = new Map<string, timeline.Event[]>();
  err: unknown;

  async list(id: agent.ID): Promise<timeline.Event[]> {
    if (this.err !== undefined) throw this.err;
    return [...(this.events.get(id.toString()) ?? [])];
  }
}
