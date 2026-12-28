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
    model: schema.optionalText, // 無ければ既定
    effort: schema.optionalText, // 無ければ既定
    archived: schema.onlyTrue,
  }),
);
type TaskRow = z.infer<typeof taskRow>;

function newTaskRow(t: task.Task): TaskRow {
  const o = t.leadIfAny();
  return {
    id: t.id.toString(),
    workspace: t.workspace.toString(),
    name: t.name.toString(),
    branch: t.branch.toString() || undefined,
    title: t.title.toString() || undefined,
    dir: t.dir.toString(),
    mode: t.mode,
    agents: t.agents.map(newAgentRow),
    lead: o !== undefined ? newAgentRow(o) : undefined,
    checkouts: schema.unlessEmpty(t.checkouts.map(newCheckoutRow)),
    model: t.choice.model.toString() || undefined,
    effort: t.choice.effort || undefined,
    archived: t.archived || undefined,
  };
}

// リードはリポとブランチを持たないので、空で書く。
function newAgentRow(a: agent.Agent): AgentRow {
  const isLead = a.role === "lead";
  return {
    id: a.id.toString(),
    role: a.role,
    name: a.name.toString(),
    title: a.title.toString() || undefined,
    repo: isLead ? "" : a.repo.toString(),
    repoDir: isLead ? "" : a.repoDir.toString(),
    worktree: a.worktree.toString(),
    branch: isLead ? "" : a.branch.toString(),
    base: isLead ? "" : a.base.toString(),
    sessionId: a.session()?.toString(),
    specPending: a.approval !== "approved" || undefined,
  };
}

function newCheckoutRow(c: task.Checkout): CheckoutRow {
  return {
    name: c.name.toString(),
    repo: c.repo.toString(),
    repoDir: c.repoDir.toString(),
    worktree: c.worktree.toString(),
    base: c.base.toString(),
    branch: c.branch.toString() || undefined,
  };
}

function taskToDomain(r: TaskRow): task.Task {
  const id = task.parseID(r.id);
  const ws = workspace.newName(r.workspace);
  const name = task.newName(r.name);
  const br = taskBranch(r);
  const title = task.newTitle(r.title ?? "");
  const dir = fspath.newAbs(r.dir);
  const mode = task.parseMode(r.mode);
  const agents = r.agents.map(agentToDomain);
  const lead = r.lead === undefined ? undefined : agentToDomain(r.lead);
  const checkouts = (r.checkouts ?? []).map(checkoutToDomain);
  const choice = new model.Choice({ model: model.parseID(r.model ?? ""), effort: model.parseEffort(r.effort ?? "") });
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
    choice,
    archived: r.archived ?? false,
  });
}

// taskBranch はタスクのブランチ名を返す。まだ決まっていなければ空の値。
// 前の版の state.json はタスクに branch が無く、エージェントがいればタスク名がブランチ名だった。
function taskBranch(r: TaskRow): branch.Name {
  if (r.branch !== undefined) {
    return branch.newName(r.branch);
  }
  if (r.agents.some((a) => a.branch !== "")) {
    return branch.newName(r.name);
  }
  return branch.zeroName;
}

function agentToDomain(r: AgentRow): agent.Agent {
  const id = agent.parseID(r.id);
  const role = agent.parseRole(r.role ?? "");
  const worktree = fspath.newAbs(r.worktree);
  let a: agent.Agent;
  if (role === "lead") {
    a = agent.newLead(id, worktree);
  } else {
    const name = agent.newName(r.name);
    const rp = repo.newPath(r.repo);
    const repoDir = fspath.newAbs(r.repoDir);
    // 空は「まだブランチが無い」
    const br = r.branch === "" ? branch.zeroName : branch.newName(r.branch);
    const base = branch.newName(r.base);
    const approval = r.specPending ? "pending" : "approved";
    const title = r.title === undefined ? agent.zeroTitle : agent.newTitle(r.title);
    a = agent.newAgent(id, name, rp, repoDir, worktree, br, base, approval).with({ title });
  }
  if (r.sessionId !== undefined) {
    a = a.withSession(agent.newSessionID(r.sessionId));
  }
  return a;
}

function checkoutToDomain(r: CheckoutRow): task.Checkout {
  return {
    name: agent.newName(r.name),
    repo: repo.newPath(r.repo),
    repoDir: fspath.newAbs(r.repoDir),
    worktree: fspath.newAbs(r.worktree),
    base: branch.newName(r.base),
    // 空は「リードがまだブランチを切っていない」
    branch: r.branch === undefined ? branch.zeroName : branch.newName(r.branch),
  };
}

function toDomainOrCorrupt(row: TaskRow): task.Task {
  try {
    return taskToDomain(row);
  } catch (e) {
    throw corrupt(`タスク ${row.id}`, e);
  }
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
    return this.store.view((st) => st.tasks.map(toDomainOrCorrupt));
  }

  find(id: task.ID): Promise<task.Task> {
    return this.findRow(
      (row) => row.id === id.toString(),
      () => new NotFoundError(`task ${id.toString()}`),
    );
  }

  findByAgent(id: agent.ID): Promise<task.Task> {
    return this.findRow(
      (row) => {
        if (row.lead !== undefined && row.lead.id === id.toString()) {
          return true;
        }
        return row.agents.some((a) => a.id === id.toString());
      },
      () => new NotFoundError(`agent ${id.toString()}`),
    );
  }

  // findRow は match する最初の行をドメインの型に戻す。なければ notFound() を投げる。
  private findRow(match: (row: TaskRow) => boolean, notFound: () => Error): Promise<task.Task> {
    return this.store.view((st) => {
      const row = st.tasks.find(match);
      if (row === undefined) {
        throw notFound();
      }
      return toDomainOrCorrupt(row);
    });
  }

  save(t: task.Task): Promise<void> {
    const row = newTaskRow(t);
    return this.store.update((st) => {
      const i = st.tasks.findIndex((r) => r.id === row.id);
      if (i >= 0) {
        st.tasks[i] = row;
        return;
      }
      st.tasks.push(row);
    });
  }

  // update は id のタスクを読み、fn を当てて保存する。読んでから書くまで store の列を持ち続けるので、
  // 同時に呼ばれても互いの更新を失わない。fn が投げたら何も書かずにそのエラーを投げる。無い ID は NotFoundError。
  // fn は store の列の中で呼ばれるため、fn から Store を呼ばない(同期の関数なので待てない)。
  async update(id: task.ID, fn: (cur: task.Task) => task.Task): Promise<task.Task> {
    let updated: task.Task | undefined;
    await this.store.update((st) => {
      const i = st.tasks.findIndex((r) => r.id === id.toString());
      const row = st.tasks[i];
      if (row === undefined) {
        throw new NotFoundError(`task ${id.toString()}`);
      }
      const next = fn(toDomainOrCorrupt(row));
      st.tasks[i] = newTaskRow(next);
      updated = next;
    });
    return updated as task.Task;
  }

  delete(id: task.ID): Promise<void> {
    return this.store.update((st) => {
      st.tasks = st.tasks.filter((r) => r.id !== id.toString());
    });
  }
}
