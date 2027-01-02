// タスクの保存。
import { z } from "zod";
import type * as appattention from "../../app/attention/watcher";
import type * as apporchestration from "../../app/orchestration/service";
import type * as appoutcome from "../../app/outcome/service";
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/repository";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as schema from "./schema";
import type { Store } from "./store";
import { corrupt } from "./workspace";

// メンバーの選択。ai はいつも書く。
const choiceRow = schema.row({
  ai: schema.text,
  model: schema.optionalText, // 無ければ既定
  effort: schema.optionalText, // 無ければ既定
});
type ChoiceRow = z.infer<typeof choiceRow>;

// role は前段の state.json には無い。読むときは必ず agent.parseRole を通す(空はエージェント)。
const agentRow = schema.row({
  id: schema.text,
  role: schema.optionalText,
  name: schema.text,
  title: schema.optionalText, // 無い行(前の版)は付けていない
  repo: schema.text,
  repoDir: schema.text,
  worktree: schema.text,
  branch: schema.text,
  base: schema.text,
  sessionId: schema.optionalText,
  specPending: schema.onlyTrue, // 無い行(前の版)は承認済み
  closed: schema.onlyTrue, // 無い行(前の版)は閉じていない
  closedAt: schema.optionalText, // ISO 8601。閉じていないか、前の版で閉じたなら無い
  choice: choiceRow.optional(), // タスクの選択と同じなら書かない。無い行(前の版)はタスクの選択と同じ
});
type AgentRow = z.infer<typeof agentRow>;

const checkoutRow = schema.row({
  name: schema.text,
  repo: schema.text,
  repoDir: schema.text,
  worktree: schema.text,
  base: schema.text,
  branch: schema.optionalText,
});
type CheckoutRow = z.infer<typeof checkoutRow>;

// 前の版はリードを "orchestrator" のキーで書いた。lead が無いか null のときだけ、そちらを読む。
function renameOrchestrator(v: unknown): unknown {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
  const o = v as Readonly<Record<string, unknown>>;
  return { ...o, lead: o["lead"] ?? o["orchestrator"] ?? undefined };
}

export const taskRow = z.preprocess(
  renameOrchestrator,
  schema.row({
    id: schema.text,
    workspace: schema.text,
    name: schema.text,
    branch: schema.optionalText,
    title: schema.optionalText,
    dir: schema.text,
    mode: schema.text,
    agents: schema.list(agentRow),
    // lead と checkouts はリードのいるタスクだけが持つ(ソロは前段の形のまま)。null と無い項目は「いない」
    lead: agentRow.optional(),
    checkouts: schema.optionalList(checkoutRow),
    // model と effort と ai は、これから作るエージェント用の選択
    model: schema.optionalText, // 無ければ既定
    effort: schema.optionalText, // 無ければ既定
    archived: schema.onlyTrue,
    ai: schema.optionalText, // 無ければ claude
    retired: schema.optionalList(schema.text), // 消したエージェントの名前
    spawnAuto: schema.onlyTrue, // これから作るエージェントの AI を自動で選ぶ。そのとき model と effort と ai は既定にし、前の版でも読めるようにする
    group: schema.optionalText,
  }),
);
type TaskRow = z.infer<typeof taskRow>;

function newTaskRow(t: task.Task): TaskRow {
  const o = t.leadIfAny();
  const auto = t.spawnChoice === "auto";
  const spawn = t.spawnChoice === "auto" ? model.defaultChoice : t.spawnChoice;
  return {
    id: t.id.toString(),
    workspace: t.workspace.toString(),
    name: t.name.toString(),
    branch: t.branch?.toString(),
    title: t.title?.toString(),
    dir: t.dir.toString(),
    mode: t.mode,
    agents: t.agents.map((a) => newAgentRow(a, spawn)),
    lead: o !== undefined ? newLeadRow(o, spawn) : undefined,
    checkouts: schema.unlessEmpty(t.checkouts.map(newCheckoutRow)),
    model: spawn.model?.toString(),
    effort: spawn.effort || undefined,
    archived: t.archived || undefined,
    ai: spawn.ai === "claude" ? undefined : spawn.ai,
    retired: schema.unlessEmpty(t.retired.map((n) => n.toString())),
    spawnAuto: auto || undefined,
    group: t.group?.toString(),
  };
}

// newChoiceRow はメンバーの選択を書く形にする。タスクの選択 spawn(自動なら既定)と同じなら書かない。
function newChoiceRow(c: model.Choice, spawn: model.Choice): ChoiceRow | undefined {
  if (c.equals(spawn)) return undefined;
  return { ai: c.ai, model: c.model?.toString(), effort: c.effort || undefined };
}

function newAgentRow(a: agent.Agent, spawn: model.Choice): AgentRow {
  return {
    id: a.id.toString(),
    role: a.role,
    name: a.name.toString(),
    title: a.title?.toString(),
    repo: a.repo.toString(),
    repoDir: a.repoDir.toString(),
    worktree: a.worktree.toString(),
    branch: a.branch?.toString() ?? "",
    base: a.base.toString(),
    sessionId: a.session()?.toString(),
    specPending: a.approval !== "approved" || undefined,
    closed: a.closed || undefined,
    closedAt: a.closedAt?.toISOString(),
    choice: newChoiceRow(a.choice, spawn),
  };
}

// リードはリポとブランチを持たないので、空で書く。
function newLeadRow(l: agent.Lead, spawn: model.Choice): AgentRow {
  return {
    id: l.id.toString(),
    role: l.role,
    name: l.name.toString(),
    title: undefined,
    repo: "",
    repoDir: "",
    worktree: l.worktree.toString(),
    branch: "",
    base: "",
    sessionId: l.session()?.toString(),
    specPending: undefined,
    closed: undefined,
    closedAt: undefined,
    choice: newChoiceRow(l.choice, spawn),
  };
}

function newCheckoutRow(c: task.Checkout): CheckoutRow {
  return {
    name: c.name.toString(),
    repo: c.repo.toString(),
    repoDir: c.repoDir.toString(),
    worktree: c.worktree.toString(),
    base: c.base.toString(),
    branch: c.branch?.toString(),
  };
}

function taskToDomain(r: TaskRow): task.Task {
  const id = task.parseID(r.id);
  const ws = workspace.newName(r.workspace);
  const name = task.newName(r.name);
  const br = taskBranch(r);
  const title = task.parseTitle(r.title ?? "");
  const dir = fspath.newAbs(r.dir);
  const mode = task.parseMode(r.mode);
  const spawn = choiceToDomain({ ai: r.ai ?? "claude", model: r.model, effort: r.effort });
  const agents = r.agents.map((a) => agentToDomain(a, spawn));
  const lead = r.lead === undefined ? undefined : leadToDomain(r.lead, spawn);
  const checkouts = (r.checkouts ?? []).map(checkoutToDomain);
  return new task.Task({
    id,
    workspace: ws,
    name,
    branch: br,
    title,
    dir,
    mode,
    agents,
    lead,
    checkouts,
    spawnChoice: r.spawnAuto ? "auto" : spawn,
    archived: r.archived ?? false,
    retired: (r.retired ?? []).map(agent.newName),
    group: r.group === undefined ? undefined : workspace.parseGroupID(r.group),
  });
}

function choiceToDomain(r: ChoiceRow): model.Choice {
  return new model.Choice({
    ai: model.parseAI(r.ai),
    model: model.parseID(r.model ?? ""),
    effort: model.parseEffort(r.effort ?? ""),
  });
}

// taskBranch はタスクのブランチ名を返す。まだ決まっていなければ undefined。
// 前の版の state.json はタスクに branch が無く、エージェントがいればタスク名がブランチ名だった。
function taskBranch(r: TaskRow): branch.Name | undefined {
  if (r.branch !== undefined) {
    return branch.newName(r.branch);
  }
  if (r.agents.some((a) => a.branch !== "")) {
    return branch.newName(r.name);
  }
  return undefined;
}

function agentToDomain(r: AgentRow, spawn: model.Choice): agent.Agent {
  const id = agent.parseID(r.id);
  requireRole(r, "agent");
  const worktree = fspath.newAbs(r.worktree);
  return new agent.Agent({
    id,
    name: agent.newName(r.name),
    repo: repo.newPath(r.repo),
    repoDir: fspath.newAbs(r.repoDir),
    worktree,
    // 空は「まだブランチが無い」
    branch: r.branch === "" ? undefined : branch.newName(r.branch),
    base: branch.newName(r.base),
    approval: r.specPending ? "pending" : "approved",
    title: r.title === undefined ? undefined : agent.newTitle(r.title),
    session: sessionOf(r),
    closed: r.closed ?? false,
    closedAt: r.closedAt === undefined ? undefined : timeOf(r.closedAt),
    choice: r.choice === undefined ? spawn : choiceToDomain(r.choice),
  });
}

// timeOf は保存した時刻を読む。読めなければ、壊れているとして投げる。
function timeOf(s: string): Date {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`時刻 ${s} を読めません`);
  return d;
}

function leadToDomain(r: AgentRow, spawn: model.Choice): agent.Lead {
  const id = agent.parseID(r.id);
  requireRole(r, "lead");
  return agent
    .newLead(id, fspath.newAbs(r.worktree))
    .withSession(sessionOf(r))
    .withChoice(r.choice === undefined ? spawn : choiceToDomain(r.choice));
}

// requireRole は、agents にリードの行が、lead にエージェントの行が入っていれば、壊れているとして投げる。
function requireRole(r: AgentRow, want: agent.Role): void {
  const role = agent.parseRole(r.role ?? "");
  if (role !== want) throw new Error(`${r.id} の役割が ${want} ではなく ${role} です`);
}

function sessionOf(r: AgentRow): agent.SessionID | undefined {
  return r.sessionId === undefined ? undefined : agent.newSessionID(r.sessionId);
}

function checkoutToDomain(r: CheckoutRow): task.Checkout {
  return {
    name: agent.newName(r.name),
    repo: repo.newPath(r.repo),
    repoDir: fspath.newAbs(r.repoDir),
    worktree: fspath.newAbs(r.worktree),
    base: branch.newName(r.base),
    // 空は「リードがまだブランチを切っていない」
    branch: r.branch === undefined ? undefined : branch.newName(r.branch),
  };
}

// メンバーが 1 件でも読めなければ、タスクごと読めない行にする(残りだけを読むと、次の保存でそのメンバーを失う)。
export const taskEntries = schema.entries(taskRow, taskToDomain);

// missing は id(タスクかメンバー)を持つ読めるタスクが無いときのエラー。読めない行にあれば「無い」とせず、壊れていると伝える。
function missing(es: readonly schema.Entry<TaskRow>[], what: string, id: string): Error {
  const u = schema.unreadableOf(es).find((x) => JSON.stringify(x.raw).includes(id));
  if (u === undefined) return new NotFoundError(`${what} ${id}`);
  return corrupt(`タスク ${schema.textOf(u, "id") ?? ""}`, new Error(u.reason));
}

// TaskRepository は app/task の Repository の実装。
export class TaskRepository
  implements apptask.Repository, appsession.AgentStore, apporchestration.Tasks, appoutcome.Tasks, appattention.Tasks
{
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  list(): Promise<task.Task[]> {
    return this.store.view((st) => schema.rowsOf(st.tasks).map(taskToDomain));
  }

  unreadable(): Promise<task.Unreadable[]> {
    return this.store.view((st) =>
      schema.unreadableOf(st.tasks).map((u) => ({
        workspace: schema.textOf(u, "workspace"),
        name: schema.textOf(u, "name"),
        title: schema.textOf(u, "title"),
        dir: schema.textOf(u, "dir"),
        reason: u.reason,
      })),
    );
  }

  find(id: task.ID): Promise<task.Task> {
    return this.findRow((row) => row.id === id.toString(), "task", id.toString());
  }

  findByAgent(id: agent.ID): Promise<task.Task> {
    return this.findRow(
      (row) => {
        if (row.lead !== undefined && row.lead.id === id.toString()) {
          return true;
        }
        return row.agents.some((a) => a.id === id.toString());
      },
      "agent",
      id.toString(),
    );
  }

  // findRow は match する最初の行をドメインの型に戻す。なければ what と id から作るエラー(missing)を投げる。
  private findRow(match: (row: TaskRow) => boolean, what: string, id: string): Promise<task.Task> {
    return this.store.view((st) => {
      const row = schema.rowsOf(st.tasks).find(match);
      if (row === undefined) throw missing(st.tasks, what, id);
      return taskToDomain(row);
    });
  }

  save(t: task.Task): Promise<void> {
    const row = newTaskRow(t);
    return this.store.update((st) => schema.put(st.tasks, row, (r) => r.id === row.id));
  }

  // update は id のタスクを読み、fn を当てて保存する。読んでから書くまで store の列を持ち続けるので、
  // 同時に呼ばれても互いの更新を失わない。fn が投げたら何も書かずにそのエラーを投げる。無い ID は NotFoundError。
  // fn は store の列の中で呼ばれるため、fn から Store を呼ばない(同期の関数なので待てない)。
  async update(id: task.ID, fn: (cur: task.Task) => task.Task): Promise<task.Task> {
    let updated: task.Task | undefined;
    await this.store.update((st) => {
      const row = schema.rowsOf(st.tasks).find((r) => r.id === id.toString());
      if (row === undefined) throw missing(st.tasks, "task", id.toString());
      const next = fn(taskToDomain(row));
      schema.put(st.tasks, newTaskRow(next), (r) => r.id === id.toString());
      updated = next;
    });
    return updated as task.Task;
  }

  delete(id: task.ID): Promise<void> {
    return this.store.update((st) => {
      st.tasks = st.tasks.filter((e) => !("row" in e) || e.row.id !== id.toString());
    });
  }
}
