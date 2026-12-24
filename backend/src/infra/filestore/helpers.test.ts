// infra/filestore のテストで共有する補助(Go の helper_test.go と task_test.go の補助に当たる)。テストは置かない。
import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as filestore from "./filestore";

const temps: string[] = [];

// テストのファイルの先頭で呼ぶ。各テストのあとに一時ディレクトリを消す。
export function setup(): void {
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
}

// Go の t.TempDir()。
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-filestore-"));
  temps.push(dir);
  return dir;
}

export function abs(raw: string): fspath.Abs {
  return fspath.newAbs(raw);
}

// jsonPaths は JSON の中の "/..." の文字列を、動いている OS の絶対パス(fspathtest.path)を JSON で書いたものに置き換える。
// Windows では C:\a\b になる(\ を JSON で逃がす)。
export function jsonPaths(s: string): string {
  return s.replace(/"\/[^"]*"/g, (q) => JSON.stringify(fspathtest.path(q.slice(1, -1))));
}

// 壊れていない状態を開く。警告が出たら落とす。
export function open(dir: fspath.Abs, io?: filestore.FileOps): filestore.Store {
  const { store, warning } = filestore.open(dir, io);
  if (warning !== "") {
    throw new Error(`壊れていないのに警告が出た: ${warning}`);
  }
  return store;
}

export function branchName(raw: string): branch.Name {
  return branch.newName(raw);
}

export function taskName(raw: string): task.Name {
  return task.newName(raw);
}

export function wsName(raw: string): workspace.Name {
  return workspace.newName(raw);
}

export function repoPath(raw: string): repo.Path {
  return repo.newPath(fspathtest.path(raw));
}

export function agentName(raw: string): agent.Name {
  return agent.newName(raw);
}

export function sessionID(raw: string): agent.SessionID {
  return agent.newSessionID(raw);
}

export function newWorkspace(): workspace.Workspace {
  return workspace.open(wsName("main"), fspathtest.abs("/w/main"), [repoPath("/ghq/github.com/kukv/tsumugi")]);
}

// newTask はセッション ID を持つエージェント 1 体のタスクを返す。
export function newTask(): task.Task {
  const a = agent
    .newAgent(
      agent.newID(),
      agentName("tsumugi"),
      repoPath("/ghq/github.com/kukv/tsumugi"),
      fspathtest.abs("/g/tsumugi"),
      fspathtest.abs("/w/main/tasks/x-を直す/tsumugi"),
      branchName("fix/x"),
      branchName("main"),
    )
    .withSession(sessionID("sess-1"));
  return task.createSolo(task.newID(), newWorkspace(), taskName("x を直す"), a);
}

// newOrchestratedTask はセッション ID つきのオーケストレーター、チェックアウト 2 つ、
// 1 つ目のチェックアウトで動くエージェント 1 体のタスクを返す。
export function newOrchestratedTask(): task.Task {
  const ws = newWorkspace();
  const name = taskName("x を足す");
  const br = branchName("feat/x");
  const dir = task.dirFor(ws, name);
  const cs: task.Checkout[] = [
    {
      name: agentName("tsumugi"),
      repo: repoPath("/ghq/github.com/kukv/tsumugi"),
      repoDir: fspathtest.abs("/g/tsumugi"),
      worktree: dir.join("tsumugi"),
      base: branchName("main"),
    },
    {
      name: agentName("structure"),
      repo: repoPath("/ghq/github.com/kukv/structure"),
      repoDir: fspathtest.abs("/g/structure"),
      worktree: dir.join("structure"),
      base: branchName("develop"),
    },
  ];
  const o = agent.newOrchestrator(agent.newID(), dir).withSession(sessionID("sess-o"));
  const first = cs[0] as task.Checkout;
  const a = agent.newAgent(agent.newID(), first.name, first.repo, first.repoDir, first.worktree, br, first.base);
  const tk = task.createOrchestrated(task.newID(), ws, name, o, cs).withBranch(br);
  return tk.with({ agents: [...tk.agents, a] });
}

// setSession は tk の id のメンバーにセッション ID を持たせたコピーを返す。
export function setSession(tk: task.Task, id: agent.ID, sid: agent.SessionID): task.Task {
  return tk.replaceAgent(tk.agent(id).withSession(sid));
}
