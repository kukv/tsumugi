// app/task のテストで共有する補助。テストは置かない。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import type * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { Recorder } from "../apptest/recorder";
import type { Deps } from "./deps";
import type { RepoChoice } from "./pick";
import { type CreateInput, Service } from "./service";
import * as tasktest from "./tasktest/fake";

export type Env = {
  svc: Service;
  tasks: tasktest.Repository;
  git: tasktest.Git;
  dirs: tasktest.Dirs;
  stopper: tasktest.Stopper;
  talks: tasktest.Talks;
  settings: tasktest.Settings;
  launches: tasktest.Launches;
  sender: tasktest.Sender;
  timeline: tasktest.Timeline;
  outbox: tasktest.Outbox;
  contexts: tasktest.Contexts;
  attachments: tasktest.Attachments;
  configRoots: tasktest.ConfigRoots;
  repos: tasktest.Repos;
  pub: Recorder;
  in: CreateInput;
  deps: Deps; // svc を作ったときの Deps(差し替えて作り直すため)
};

// fixLogin はテストで切るブランチ名。タスク名 fix-login とは別に決める。
export const fixLogin = branch.newName("fix-login");

// closedAt はテストの今の時刻(エージェントを閉じた時刻になる)。
export const closedAt = new Date("2027-01-02T03:04:05.000Z");

// title はテストで作るエージェントの表示名。
export const title = agent.newTitle("ログインの修正");

// soloWorktree は newEnv の既定(tsumugi を 1 つ選ぶ)のタスクの、tsumugi の worktree。
export const soloWorktree = "/ws/alpha/tasks/fix-login/tsumugi";
export const soloRepoDir = "/ghq/github.com/kukv/tsumugi";
export const auroraRepoDir = "/ghq/github.com/kukv/aurora";

// opus は最後に取れた一覧にある、ただ 1 つのモデル。エフォートは high だけに対応する。
export const opus = new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["high"] });

export const abs = fspathtest.abs;
export const path = fspathtest.path;

export function newEnv(): Env {
  const wsName = workspace.newName("alpha");
  const ws = workspace.open(wsName, abs("/ws/alpha"), []);
  const dirs = new tasktest.Dirs();
  const tasks = new tasktest.Repository();
  const git = new tasktest.Git({ dirs, defaultBranch: branch.newName("main") });
  const stopper = new tasktest.Stopper();
  const talks = new tasktest.Talks();
  const saved = new tasktest.Settings();
  const launches = new tasktest.Launches();
  const sender = new tasktest.Sender();
  const timeline = new tasktest.Timeline();
  const outbox = new tasktest.Outbox();
  const contexts = new tasktest.Contexts();
  const attachments = new tasktest.Attachments();
  const configRoots = new tasktest.ConfigRoots();
  const repos = new tasktest.Repos();
  const pub = new Recorder();
  const deps: Deps = {
    tasks,
    workspaces: new tasktest.Workspaces([ws]),
    git,
    dirs,
    stopper,
    talks,
    settings: saved,
    launches,
    sender,
    specReviews: new tasktest.SpecReviews([ws]),
    timeline,
    outbox,
    contexts,
    attachments,
    configRoots,
    models: { last: async () => [opus] },
    repos,
    publisher: pub,
    now: () => closedAt,
    newTaskID: task.newID,
    newAgentID: agent.newID,
  };
  return {
    svc: new Service(deps),
    tasks,
    git,
    dirs,
    stopper,
    talks,
    settings: saved,
    launches,
    sender,
    timeline,
    outbox,
    contexts,
    attachments,
    configRoots,
    repos,
    pub,
    in: { workspace: wsName, name: task.newName("fix-login"), repos: choices(soloRepoDir) },
    deps,
  };
}

// choices は選んだリポの並び。base は undefined(デフォルトブランチ)。
export function choices(...paths: string[]): RepoChoice[] {
  return paths.map((p) => ({ repo: repo.newPath(path(p)), base: undefined }));
}

// paths は呼び出しの path を順に返す。
export function paths(cs: readonly tasktest.Call[]): fspath.Abs[] {
  return cs.map((c) => c.path);
}

// 投げたものを返す。投げなければ落とす。
export async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

// 投げた Error の message を返す。
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// createdTask は create 済みのタスクを返す。
export async function createdTask(e: Env): Promise<task.Task> {
  const got = await e.svc.create(e.in);
  e.git.calls = [];
  e.pub.clear();
  return got;
}

// branchedTask は unbranchedAgent のエージェントがブランチ fix-login を切ったあとのタスクを返す。
export async function branchedTask(e: Env): Promise<task.Task> {
  let tk = await unbranchedAgent(e);
  const a = first(tk.agents);
  await e.git.switchCreate(a.worktree, fixLogin);
  tk = task.giveBranch(tk, a.id, fixLogin);
  await e.tasks.save(tk);
  e.git.calls = [];
  return tk;
}

// leadTask は aurora と stratus を選んで作ったタスク(エージェント 0 体)を返す。
export async function leadTask(e: Env): Promise<task.Task> {
  e.in = { ...e.in, repos: choices(auroraRepoDir, "/ghq/github.com/kukv/stratus") };
  return createdTask(e);
}

// spawn は最初の 1 体で決めるブランチ名 fix-login で、承認を求めるリードとしてエージェントを増やす。2 体目からも同じ名前を渡せる。
export function spawn(e: Env, id: task.ID, ref: string): Promise<agent.Agent> {
  return e.svc.spawn(id, ref, fixLogin, title, model.defaultChoice, true);
}

export async function taskBranch(e: Env, id: task.ID): Promise<branch.Name | undefined> {
  return (await e.tasks.find(id)).branch;
}

// legacySolo は、移す前の保存データにある、まだブランチの無いソロのタスク(worktree は detached)を保存して返す。
export async function legacySolo(e: Env): Promise<task.Task> {
  const main = branch.newName("main");
  await e.git.addDetachedWorktree(abs(soloRepoDir), abs(soloWorktree), main);
  const a = agent.newAgent(
    agent.newID(),
    agent.newName("tsumugi"),
    repo.newPath(path(soloRepoDir)),
    abs(soloRepoDir),
    abs(soloWorktree),
    undefined,
    main,
    "approved",
  );
  const ws = workspace.open(e.in.workspace, abs("/ws/alpha"), []);
  const tk = new task.Task({
    id: task.newID(),
    workspace: ws.name,
    name: e.in.name,
    branch: a.branch,
    dir: task.dirFor(ws, e.in.name),
    mode: "solo",
    agents: [a],
  });
  await e.tasks.save(tk);
  e.git.calls = [];
  return tk;
}

// unbranchedAgent は、リードと、まだブランチの無いエージェント tsumugi が 1 体いるタスク(ソロから移した形)を保存して返す。
export async function unbranchedAgent(e: Env): Promise<task.Task> {
  const solo = await legacySolo(e);
  const tk = task.migrateSolo(solo, agent.newLead(agent.newID(), solo.dir));
  await e.tasks.save(tk);
  return tk;
}

// agentUndecided は、unbranchedAgent に aurora を足したタスク(名前はまだ決まっていない)を返す。
export async function agentUndecided(e: Env): Promise<task.Task> {
  const tk = await unbranchedAgent(e);
  await e.svc.add(tk.id, path(auroraRepoDir), undefined);
  e.git.calls = [];
  return e.tasks.find(tk.id);
}

export function checkoutNames(cs: readonly task.Checkout[]): string[] {
  return cs.map((c) => c.name.toString());
}

// first は先頭の要素を返す。無ければ落とす。
export function first<T>(xs: readonly T[]): T {
  const x = xs[0];
  if (x === undefined) throw new Error("空");
  return x;
}

// at は i 番目の要素を返す。無ければ落とす。
export function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`${i} 番目が無い`);
  return x;
}

// leadOf はタスクのリードを返す。いなければ落とす。
export function leadOf(t: task.Task): agent.Lead {
  if (t.lead === undefined) throw new Error("リードがいない");
  return t.lead;
}

// yieldToOthers は、ほかの仕事が進めるよう一度だけマクロタスクに譲る(フェイクはマイクロタスクで進むので、
// 直列でなければ割り込んだ側はこのあいだに終わる)。
export function yieldToOthers(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

// within は p が ms までに決まらなければ落とす。
export async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(what)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
