// タスクの保存。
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
import * as decode from "./decode";
import type { Store } from "./store";
import { corrupt } from "./workspace";

export type TaskRow = {
  id: string;
  workspace: string;
  name: string;
  branch: string; // 空なら書かない
  title: string; // 空なら書かない
  dir: string;
  mode: string;
  agents: AgentRow[];
  // lead と checkouts はリードのいるタスクだけが持つ(ソロは前段の形のまま)。
  lead: AgentRow | undefined;
  checkouts: CheckoutRow[]; // 空なら書かない
  model: string; // 既定(空)なら書かない
  effort: string; // 既定(空)なら書かない
  archived: boolean; // アーカイブしたときだけ書く
};

// AgentRow の role は前段の state.json には無い。読むときは必ず agent.parseRole を通す(空はエージェント)。
type AgentRow = {
  id: string;
  role: string; // 空なら書かない
  name: string;
  title: string; // 空なら書かない。無い行(前の版)は付けていない
  repo: string;
  repoDir: string;
  worktree: string;
  branch: string;
  base: string;
  sessionId: string; // 空なら書かない
  specPending: boolean; // 承認待ちのときだけ書く。無い行(前の版)は承認済み
};

type CheckoutRow = {
  name: string;
  repo: string;
  repoDir: string;
  worktree: string;
  base: string;
  branch: string; // 空なら書かない
};

function newTaskRow(t: task.Task): TaskRow {
  const o = t.leadIfAny();
  return {
    id: t.id.toString(),
    workspace: t.workspace.toString(),
    name: t.name.toString(),
    branch: t.branch.toString(),
    title: t.title.toString(),
    dir: t.dir.toString(),
    mode: t.mode,
    agents: t.agents.map(newAgentRow),
    lead: o.ok ? newAgentRow(o.value) : undefined,
    checkouts: t.checkouts.map((c) => ({
      name: c.name.toString(),
      repo: c.repo.toString(),
      repoDir: c.repoDir.toString(),
      worktree: c.worktree.toString(),
      base: c.base.toString(),
      branch: c.branch.toString(),
    })),
    model: t.choice.model.toString(),
    effort: t.choice.effort,
    archived: t.archived,
  };
}

// newAgentRow はリードならリポとブランチを書かない(空の値の repo.Path を書かないため)。
function newAgentRow(a: agent.Agent): AgentRow {
  const row: AgentRow = {
    id: a.id.toString(),
    role: a.role,
    name: a.name.toString(),
    title: a.title.toString(),
    repo: "",
    repoDir: "",
    worktree: a.worktree.toString(),
    branch: "",
    base: "",
    sessionId: "",
    specPending: !agent.isApproved(a.approval),
  };
  if (!agent.isLead(a.role)) {
    row.repo = a.repo.toString();
    row.repoDir = a.repoDir.toString();
    row.branch = a.branch.toString();
    row.base = a.base.toString();
  }
  const sid = a.session();
  if (sid.ok) {
    row.sessionId = sid.value.toString();
  }
  return row;
}

// encodeTaskRow は前の版から引き継いだ項目の順の JSON にする(omitempty の項目は空なら書かない)。
export function encodeTaskRow(r: TaskRow): Record<string, unknown> {
  const out: Record<string, unknown> = { id: r.id, workspace: r.workspace, name: r.name };
  if (r.branch !== "") out["branch"] = r.branch;
  if (r.title !== "") out["title"] = r.title;
  out["dir"] = r.dir;
  out["mode"] = r.mode;
  out["agents"] = r.agents.map(encodeAgentRow);
  if (r.lead !== undefined) out["lead"] = encodeAgentRow(r.lead);
  if (r.checkouts.length > 0) out["checkouts"] = r.checkouts.map(encodeCheckoutRow);
  if (r.model !== "") out["model"] = r.model;
  if (r.effort !== "") out["effort"] = r.effort;
  if (r.archived) out["archived"] = true;
  return out;
}

function encodeAgentRow(r: AgentRow): Record<string, unknown> {
  const out: Record<string, unknown> = { id: r.id };
  if (r.role !== "") out["role"] = r.role;
  out["name"] = r.name;
  if (r.title !== "") out["title"] = r.title;
  out["repo"] = r.repo;
  out["repoDir"] = r.repoDir;
  out["worktree"] = r.worktree;
  out["branch"] = r.branch;
  out["base"] = r.base;
  if (r.sessionId !== "") out["sessionId"] = r.sessionId;
  if (r.specPending) out["specPending"] = true;
  return out;
}

function encodeCheckoutRow(r: CheckoutRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: r.name,
    repo: r.repo,
    repoDir: r.repoDir,
    worktree: r.worktree,
    base: r.base,
  };
  if (r.branch !== "") out["branch"] = r.branch;
  return out;
}

export function decodeTaskRow(v: unknown): TaskRow {
  const w = "taskRow";
  const o = decode.object(v, w);
  // 前の版はリードを "orchestrator" のキーで書いた
  const lead = decode.field(o, "lead") ?? decode.field(o, "orchestrator");
  return {
    id: decode.str(o, "id", w),
    workspace: decode.str(o, "workspace", w),
    name: decode.str(o, "name", w),
    branch: decode.str(o, "branch", w),
    title: decode.str(o, "title", w),
    dir: decode.str(o, "dir", w),
    mode: decode.str(o, "mode", w),
    agents: decode.list(o, "agents", w, decodeAgentRow),
    // null と無い項目は「いない」
    lead: lead === undefined || lead === null ? undefined : decodeAgentRow(lead),
    checkouts: decode.list(o, "checkouts", w, decodeCheckoutRow),
    model: decode.str(o, "model", w),
    effort: decode.str(o, "effort", w),
    archived: decode.bool(o, "archived", w),
  };
}

function decodeAgentRow(v: unknown): AgentRow {
  const w = "agentRow";
  const o = decode.object(v, w);
  return {
    id: decode.str(o, "id", w),
    role: decode.str(o, "role", w),
    name: decode.str(o, "name", w),
    title: decode.str(o, "title", w),
    repo: decode.str(o, "repo", w),
    repoDir: decode.str(o, "repoDir", w),
    worktree: decode.str(o, "worktree", w),
    branch: decode.str(o, "branch", w),
    base: decode.str(o, "base", w),
    sessionId: decode.str(o, "sessionId", w),
    specPending: decode.bool(o, "specPending", w),
  };
}

function decodeCheckoutRow(v: unknown): CheckoutRow {
  const w = "checkoutRow";
  const o = decode.object(v, w);
  return {
    name: decode.str(o, "name", w),
    repo: decode.str(o, "repo", w),
    repoDir: decode.str(o, "repoDir", w),
    worktree: decode.str(o, "worktree", w),
    base: decode.str(o, "base", w),
    branch: decode.str(o, "branch", w),
  };
}

function taskToDomain(r: TaskRow): task.Task {
  const id = task.parseID(r.id);
  const ws = workspace.newName(r.workspace);
  const name = task.newName(r.name);
  const br = taskBranch(r);
  const title = task.newTitle(r.title);
  const dir = fspath.newAbs(r.dir);
  const mode = task.parseMode(r.mode);
  const agents = r.agents.map(agentToDomain);
  const lead = r.lead === undefined ? undefined : agentToDomain(r.lead);
  const checkouts = r.checkouts.map(checkoutToDomain);
  const choice = new model.Choice({ model: model.parseID(r.model), effort: model.parseEffort(r.effort) });
  return new task.Task({
    id,
    workspace: ws,
    name,
    branch: br,
    title,
    dir,
    mode,
    agents,
    lead: lead === undefined ? { ok: false } : { ok: true, value: lead },
    checkouts,
    choice,
    archived: r.archived,
  });
}

// taskBranch はタスクのブランチ名を返す。まだ決まっていなければ空の値。
// 前の版の state.json はタスクに branch が無く、エージェントがいればタスク名がブランチ名だった。
function taskBranch(r: TaskRow): branch.Name {
  if (r.branch !== "") {
    return branch.newName(r.branch);
  }
  if (r.agents.some((a) => a.branch !== "")) {
    return branch.newName(r.name);
  }
  return branch.zeroName;
}

function agentToDomain(r: AgentRow): agent.Agent {
  const id = agent.parseID(r.id);
  const role = agent.parseRole(r.role);
  const worktree = fspath.newAbs(r.worktree);
  let a: agent.Agent;
  if (agent.isLead(role)) {
    a = agent.newLead(id, worktree);
  } else {
    const name = agent.newName(r.name);
    const rp = repo.newPath(r.repo);
    const repoDir = fspath.newAbs(r.repoDir);
    // 空は「まだブランチが無い」
    const br = r.branch === "" ? branch.zeroName : branch.newName(r.branch);
    const base = branch.newName(r.base);
    const approval = r.specPending ? agent.approvalPending : agent.approvalApproved;
    const title = r.title === "" ? agent.zeroTitle : agent.newTitle(r.title);
    a = agent.newAgent(id, name, rp, repoDir, worktree, br, base, approval).with({ title });
  }
  if (r.sessionId !== "") {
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
    branch: r.branch === "" ? branch.zeroName : branch.newName(r.branch),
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

  list(_signal?: AbortSignal): Promise<task.Task[]> {
    return this.store.view((st) => st.tasks.map(toDomainOrCorrupt));
  }

  find(id: task.ID, _signal?: AbortSignal): Promise<task.Task> {
    return this.findRow(
      (row) => row.id === id.toString(),
      () => new NotFoundError(`task ${id.toString()}`),
    );
  }

  findByAgent(id: agent.ID, _signal?: AbortSignal): Promise<task.Task> {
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

  save(t: task.Task, _signal?: AbortSignal): Promise<void> {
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
  async update(id: task.ID, fn: (cur: task.Task) => task.Task, _signal?: AbortSignal): Promise<task.Task> {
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

  delete(id: task.ID, _signal?: AbortSignal): Promise<void> {
    return this.store.update((st) => {
      st.tasks = st.tasks.filter((r) => r.id !== id.toString());
    });
  }
}
