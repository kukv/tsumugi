// task のテストで共有する補助。
// テストは無い。ほかのテストのファイルから import して使う。
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import type * as fspath from "../fspath/fspath";
import * as repo from "../repo/repo";
import * as workspace from "../workspace/workspace";
import * as task from "./task";

export function mustBranch(s: string): branch.Name {
  return branch.newName(s);
}

export function mustTaskName(raw: string): task.Name {
  return task.newName(raw);
}

export function mustName(raw: string): agent.Name {
  return agent.newName(raw);
}

export function mustAbs(raw: string): fspath.Abs {
  return fspathtest.abs(raw);
}

// 名前が name のエージェントを作る。
export function newAgent(name: string): agent.Agent {
  const n = agent.newName(name);
  const r = repo.newPath(fspathtest.path("/ghq/" + name));
  const dir = fspathtest.abs("/ghq/" + name);
  return agent.newAgent(
    agent.newID(),
    n,
    r,
    dir,
    dir.join("wt"),
    mustBranch("feature/login"),
    mustBranch("main"),
    agent.approvalApproved,
  );
}

export function newWorkspace(): workspace.Workspace {
  const n = workspace.newName("work");
  const dir = fspathtest.abs("/w/work");
  return workspace.open(n, dir, []);
}

// a のブランチを b にしたコピー。
export function withAgentBranch(a: agent.Agent, b: branch.Name): agent.Agent {
  const s = a.session();
  return new agent.Agent({
    id: a.id,
    role: a.role,
    name: a.name,
    repo: a.repo,
    repoDir: a.repoDir,
    worktree: a.worktree,
    branch: b,
    base: a.base,
    session: s.ok ? s.value : agent.zeroSessionID,
  });
}

// タスクのオーケストレーター。いなければテストを落とす。
export function orch(tk: task.Task): agent.Agent {
  if (!tk.orchestrator.ok) throw new Error("オーケストレーターがいません");
  return tk.orchestrator.value;
}

// tk の i 番目のエージェント。範囲の外ならテストを落とす。
export function agentAt(tk: task.Task, i: number): agent.Agent {
  const a = tk.agents[i];
  if (a === undefined) throw new Error(`Agents[${i}] がありません`);
  return a;
}

// pick は path を本体の絶対パスとして選ぶ。"/" で始まらない path は /ghq/ の下に置く。
export function pick(path: string): task.Pick {
  const p = path.startsWith("/") ? path : "/ghq/" + path;
  const r = repo.newPath(fspathtest.path(p));
  return { repo: r, repoDir: r.dir(), base: mustBranch("main") };
}

// orchestratedTask は repos を選んだオーケストレーターのいるタスク(名前 feature/x)を作る。
export function orchestratedTask(...repos: string[]): task.Task {
  const ws = newWorkspace();
  const name = mustTaskName("feature/x");
  const dir = task.dirFor(ws, name);
  const cs = task.planCheckouts(dir, repos.map(pick));
  return task.createOrchestrated(task.newID(), ws, name, agent.newOrchestrator(agent.newID(), dir), cs);
}

// soloTask はソロのエージェント(名前はリポ名)が 1 体いるタスクを作る。
export function soloTask(repoPath: string): task.Task {
  const ws = newWorkspace();
  const name = mustTaskName("feature/x");
  const dir = task.dirFor(ws, name);
  const p = pick(repoPath);
  const n = mustName(p.repo.name());
  const a = agent.newAgent(
    agent.newID(),
    n,
    p.repo,
    p.repoDir,
    dir.join(n.toString()),
    mustBranch("feature/x"),
    p.base,
    agent.approvalApproved,
  );
  return legacySolo(task.newID(), ws, name, a);
}

// legacySolo は移す前の保存データにあるソロのタスク(エージェント a が 1 体)を作る。
export function legacySolo(id: task.ID, ws: workspace.Workspace, name: task.Name, a: agent.Agent): task.Task {
  return new task.Task({
    id,
    workspace: ws.name,
    name,
    branch: a.branch,
    dir: task.dirFor(ws, name),
    mode: task.modeSolo,
    agents: [a],
  });
}

export function mustPlanAdded(tk: task.Task, ...repos: string[]): readonly task.Checkout[] {
  return tk.planAdded(repos.map(pick));
}

export function checkoutNames(cs: readonly task.Checkout[]): string[] {
  return cs.map((c) => c.name.toString());
}

// migrated はソロのタスクをリード付きに移したタスクを返す。
export function migrated(solo: task.Task): task.Task {
  return solo.migrateSolo(agent.newOrchestrator(agent.newID(), solo.dir));
}

export function mustCheckout(tk: task.Task, ref: string): task.Checkout {
  return tk.findCheckout(ref);
}

// addPlanned は計画どおりのエージェントを足したタスクを返す。
export function addPlanned(tk: task.Task, p: task.SpawnPlan): task.Task {
  const a = agent.newAgent(
    agent.newID(),
    p.name,
    p.checkout.repo,
    p.checkout.repoDir,
    p.worktree,
    p.branch,
    p.checkout.base,
    agent.approvalApproved,
  );
  return tk.addAgent(a);
}
