// main のテストで共有する補助。テストは置かない。
import { Recorder } from "../app/apptest/recorder";
import * as attachmenttest from "../app/attachment/attachmenttest/fake";
import { Service as AttachmentService } from "../app/attachment/service";
import * as attentiontest from "../app/attention/attentiontest/fake";
import { Watcher } from "../app/attention/watcher";
import { Service as OrchestrationService } from "../app/orchestration/service";
import * as outcometest from "../app/outcome/outcometest/fake";
import { Service as OutcomeService } from "../app/outcome/service";
import * as remotetest from "../app/remote/remotetest/fake";
import { Service as RemoteService } from "../app/remote/service";
import type { StartOptions } from "../app/session/cli";
import { Manager } from "../app/session/manager";
import * as sessiontest from "../app/session/sessiontest/fake";
import type { Dirs as SettingsDirs } from "../app/settings/dirs";
import type { RemoteRepository, Repository as SettingsRepository } from "../app/settings/repository";
import { Service as SettingsService } from "../app/settings/service";
import { Service as TaskService } from "../app/task/service";
import * as tasktest from "../app/task/tasktest/fake";
import { Service as WorkspaceService } from "../app/workspace/service";
import * as workspacetest from "../app/workspace/workspacetest/fake";
import * as agent from "../domain/agent/agent";
import * as attachment from "../domain/attachment/attachment";
import * as branch from "../domain/branch/branch";
import * as fspath from "../domain/fspath/fspath";
import * as model from "../domain/model/model";
import * as outcome from "../domain/outcome/outcome";
import * as repo from "../domain/repo/repo";
import * as settings from "../domain/settings/settings";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import { type Deps, Service } from "./service";

// settingsRepository は保存済みの設定を返すだけのインメモリ実装。
export class InMemorySettings implements SettingsRepository {
  saved: settings.Settings;

  constructor(saved: settings.Settings = new settings.Settings({ locations: undefined })) {
    this.saved = saved;
  }

  async load(): Promise<settings.Settings> {
    return this.saved;
  }

  async save(s: settings.Settings): Promise<void> {
    this.saved = s;
  }
}

// InMemoryRemote はリモート接続のオンオフのインメモリ実装。
export class InMemoryRemote implements RemoteRepository {
  on = false;

  async load(): Promise<boolean> {
    return this.on;
  }

  async save(on: boolean): Promise<void> {
    this.on = on;
  }
}

// EnsureDirs は app/settings の Dirs のフェイク。作ったつもりのフォルダを覚えるだけ。
export class EnsureDirs implements SettingsDirs {
  readonly made: fspath.Abs[] = [];

  async ensureDir(dir: fspath.Abs): Promise<void> {
    this.made.push(dir);
  }
}

// countRepos は /src にリポジトリが 2 つあり、ほかのフォルダは無いものとして数える。
async function countRepos(root: fspath.Abs): Promise<{ exists: boolean; repos: number }> {
  if (root.toString() === fspathtest.path("/src")) return { exists: true, repos: 2 };
  return { exists: false, repos: 0 };
}

// Env はインメモリのフェイクで組んだサービスと、その中身。エージェントは最初は動いていない(停止中)。
export type Env = {
  s: Service;
  deps: Deps;
  wsRepo: workspacetest.Repository;
  wsDirs: workspacetest.Dirs;
  settings: InMemorySettings;
  tasks: tasktest.Repository;
  git: tasktest.Git;
  cli: sessiontest.Adapter;
  tl: sessiontest.Timeline;
  sessions: Manager;
  picked: string[]; // pickFolder が返すもの
  opened: string[]; // openExternal に渡された URL
  openedPaths: string[]; // openPath に渡されたパス
  savedTo: string[]; // saveSvg に渡されたフォルダ
};

// 使用率を取るためだけに CLI を起動する指定。
const probe: StartOptions = {
  cwd: fspath.zeroAbs,
  systemPrompt: "",
  choice: model.defaultChoice,
  resume: undefined,
  resumeAt: "",
  configRoot: undefined,
  pluginDir: fspath.zeroAbs,
  env: [],
  permissionMode: "",
  allowedTools: [],
  disallowedTools: [],
  readable: [],
  hidden: [],
  guard: undefined,
  sandbox: undefined,
  tools: [],
};

// afterEach で stopAll する
export const live: Manager[] = [];

export async function stopLive(): Promise<void> {
  await Promise.all(live.splice(0).map((m) => m.stopAll()));
}

export function newEnv(
  ws: readonly workspace.Workspace[],
  ts: readonly task.Task[],
  candidates: readonly repo.Candidate[],
): Env {
  const locations = settings.newLocations([fspathtest.abs("/ghq")], fspathtest.abs("/ws"));
  const watch = new sessiontest.Watch();
  const wsRepo = new workspacetest.Repository({ items: [...ws] });
  const wsDirs = new workspacetest.Dirs();
  const st = new InMemorySettings(new settings.Settings({ locations }));
  const tasks = new tasktest.Repository();
  tasks.items = [...ts];
  const cli = new sessiontest.Adapter(watch);
  const tl = new sessiontest.Timeline(watch);
  const models = new sessiontest.ModelStore(watch);
  const files = new attachmenttest.Store(fspathtest.abs("/att"));
  const sessions = new Manager({
    clis: { claude: cli, openai: cli },
    agents: tasks,
    settings: st,
    timeline: tl,
    outbox: new sessiontest.Outbox(watch),
    publisher: new Recorder(),
    commands: new sessiontest.CommandStore(watch),
    models,
    attachments: files,
    applied: new sessiontest.AppliedStore(),
    contexts: new sessiontest.ContextStore(),
    configRoots: new sessiontest.ConfigRoots(),
    spec: async (_t, a) => ({
      cwd: a.worktree,
      systemPrompt: "",
      choice: model.defaultChoice,
      resume: undefined,
      resumeAt: "",
      configRoot: undefined,
      pluginDir: fspath.zeroAbs,
      env: [],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [],
      hidden: [],
      guard: undefined,
      sandbox: undefined,
      tools: [],
    }),
    now: () => new Date(),
    newMessageID: () => crypto.randomUUID(),
    probes: { claude: probe, openai: probe },
  });
  live.push(sessions);
  const workspaces = new WorkspaceService({
    repo: wsRepo,
    dirs: wsDirs,
    repos: new workspacetest.RepoScanner({ candidates: [...candidates] }),
    st,
    ts: new workspacetest.Tasks(),
  });
  const dirs = new tasktest.Dirs();
  const git = new tasktest.Git({ dirs, defaultBranch: branch.newName("main") });
  const taskService = new TaskService({
    tasks,
    workspaces: new tasktest.Workspaces(ws),
    git,
    dirs,
    stopper: sessions,
    now: () => new Date(),
    talks: sessions,
    settings: st,
    launches: new tasktest.Launches(),
    sender: sessions,
    specReviews: workspaces,
    timeline: tl,
    outbox: new tasktest.Outbox(),
    contexts: new tasktest.Contexts(),
    attachments: new tasktest.Attachments(),
    configRoots: new tasktest.ConfigRoots(),
    models,
    repos: new tasktest.Repos(),
    publisher: new Recorder(),
    newTaskID: task.newID,
    newAgentID: agent.newID,
  });
  const log = new attentiontest.Log();
  const outlog = new outcometest.Log();
  const picked: string[] = [];
  const opened: string[] = [];
  const openedPaths: string[] = [];
  const savedTo: string[] = [];
  const clock = new remotetest.FakeClock();
  const remote = new RemoteService({
    transport: new remotetest.FakeTransport(new remotetest.FakeNetwork(), "192.0.2.1"),
    catalog: new remotetest.FakeCatalog(),
    publisher: new Recorder(),
    now: clock.now,
    random: (n) => new Uint8Array(n),
    name: "この PC",
    operations: ["tasks"],
    after: clock.after,
    focused: () => false,
    notify: () => {},
    unavailable: undefined,
    repository: new remotetest.MemoryRepository(),
    lock: new remotetest.MemoryLock(),
  });
  const deps: Deps = {
    workspaces,
    settings: new SettingsService({
      r: st,
      remote: new InMemoryRemote(),
      remoteSwitch: remote,
      d: new EnsureDirs(),
      importer: workspaces,
      models,
      sweepClosed: () => taskService.sweepClosed(),
      checker: { check: async () => {} },
      stopper: sessions,
    }),
    codexUnavailable: "",
    remote,
    tasks: taskService,
    sessions,
    orchestration: new OrchestrationService({
      tasks,
      spawner: taskService,
      sessions,
      timeline: tl,
      reviews: { required: async () => true },
      settings: st,
      models: { last: async () => [] },
      now: () => new Date(),
    }),
    // Outcomes と Attention は使わないが、型で要るので使わないフェイクで組む
    outcomes: new OutcomeService({
      tasks,
      git: new outcometest.Git({ log: outlog }),
      gitHub: new outcometest.GitHub({ log: outlog, origin: outcome.newRemote("github.com", "kukv", "tsumugi", true) }),
      sessions,
      now: () => new Date(),
    }),
    attention: new Watcher({
      tasks,
      notifier: new attentiontest.Notifier(log),
      badge: new attentiontest.Badge(log),
      focused: () => true,
    }),
    attachments: new AttachmentService({
      store: files,
      tasks,
      newID: attachment.newID,
    }),
    warnings: { list: ["版が違います"], ready: Promise.resolve() },
    countRepos,
    suggestedRepoRoot: fspathtest.abs("/Users/me/ghq"),
    pickFolder: async () => picked,
    openExternal: (url) => {
      opened.push(url);
      return true;
    },
    openPath: (p) => {
      openedPaths.push(p);
      return true;
    },
    writeClipboard: () => {},
    pickSaveFolder: async () => picked,
    saveSvg: async (dir) => {
      savedTo.push(dir.toString());
      return "diagram.svg";
    },
  };
  return {
    s: new Service(deps),
    deps,
    wsRepo,
    wsDirs,
    settings: st,
    tasks,
    git,
    cli,
    tl,
    sessions,
    picked,
    opened,
    openedPaths,
    savedTo,
  };
}

// ソロのタスク(移す前の保存データにだけある形)。
export function soloTask(): { tk: task.Task; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/login");
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000002"),
    agent.newName("tsumugi"),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/tsumugi")),
    fspathtest.abs("/ghq/github.com/kukv/tsumugi"),
    fspathtest.abs("/ws/alpha/tasks/feature-login/tsumugi"),
    branch.newName("feature/login"),
    branch.newName("main"),
    "approved",
  );
  const tk = new task.Task({
    id: task.parseID("0193f3a0-0000-7000-8000-000000000001"),
    workspace: ws.name,
    name,
    branch: a.branch,
    dir: task.dirFor(ws, name),
    mode: "solo",
    agents: [a],
  });
  return { tk, a };
}

// aurora と warden-tf を選んだタスクと、そのリードとエージェント aurora。
// タスクには aurora の 2 体目(worktree aurora-2)もいる。
export function leadTask(): { tk: task.Task; o: agent.Lead; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/sso");
  const dir = task.dirFor(ws, name);
  const checkout = (owner: string, n: string, base: string): task.Checkout => ({
    name: agent.newName(n),
    repo: repo.newPath(fspathtest.path(`/ghq/github.com/${owner}/${n}`)),
    repoDir: fspathtest.abs(`/ghq/github.com/${owner}/${n}`),
    worktree: dir.join(n),
    base: branch.newName(base),
    branch: undefined,
  });
  const cs = [checkout("kukv", "aurora", "main"), checkout("acme", "warden-tf", "develop")];
  const c0 = cs[0];
  if (c0 === undefined) throw new Error("checkout がありません");
  const o = agent.newLead(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), dir);
  const created = task.createWithLead(task.parseID("0193f3a0-0000-7000-8000-000000000001"), ws, name, o, cs);
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000004"),
    c0.name,
    c0.repo,
    c0.repoDir,
    c0.worktree,
    branch.newName("feature/sso"),
    c0.base,
    "approved",
  );
  const a2 = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000005"),
    agent.newName("aurora-2"),
    c0.repo,
    c0.repoDir,
    dir.join("aurora-2"),
    branch.newName("feature/sso-2"),
    c0.base,
    "approved",
  );
  return { tk: created.with({ agents: [a, a2] }), o, a };
}
