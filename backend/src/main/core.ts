// コアを手で組み立てる。起動の順は composeCore のコメントに書く。
// コアは窓も、つながっている画面の数も知らない。手元の画面は compose.ts がつなぐ。
// 利用者の環境に触れるもの(System)は引数で受け、テストでは偽物に差し替える。
// 前の版から変えたところ:
// - hook と mcp の入口、ws のソケット、実行ファイルの場所を道具に渡すことは無い(道具とガードはアプリの中で動く)。
// - filestore.open は ghq root を受けない(前の版からの移行が無い)。ghq root は置き場所の候補にだけ使う。
// - 版の確かめ(claude --version)は待たずに窓を出す。警告の欄の要求が、確かめが終わるのを待つ。
import { Service as AttachmentService } from "../app/attachment/service";
import { Pending } from "../app/attention/pending";
import type * as app from "../app/events";
import { Publishers } from "../app/events";
import { Service as OrchestrationService } from "../app/orchestration/service";
import { Service as OutcomeService } from "../app/outcome/service";
import type { Adapter, StartOptions } from "../app/session/cli";
import { Manager } from "../app/session/manager";
import type { CommandStore, ModelStore } from "../app/session/repository";
import { Service as SettingsService } from "../app/settings/service";
import { type Migration, Service as TaskService } from "../app/task/service";
import { Service as WorkspaceService } from "../app/workspace/service";
import * as agent from "../domain/agent/agent";
import * as attachment from "../domain/attachment/attachment";
import { errorText } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import * as model from "../domain/model/model";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import { ClaudeAdapter } from "../infra/agent/claude/adapter";
import { checkVersion } from "../infra/agent/claude/version";
import { Attachments } from "../infra/attachments/attachments";
import * as config from "../infra/config/config";
import * as filestore from "../infra/filestore/filestore";
import { Ghq } from "../infra/ghq/ghq";
import { Git } from "../infra/git/git";
import { GitHub } from "../infra/github/github";
import * as plugin from "../infra/plugin/plugin";
import { withTimeout } from "../infra/proc/proc";
import { Scanner } from "../infra/reposcan/reposcan";
import { importEnv } from "../infra/shellenv/shellenv";
import { Dirs } from "../infra/workspacedir/workspacedir";
import type { ApiErrorBody } from "../rpc/schema";
import { type Client, Connection } from "./connection";
import { errorMarshaler } from "./errors";
import { composeHostGit, hostWritable } from "./hostgit";
import { startLog } from "./log";
import { coreHandlers } from "./rpc";
import { Service } from "./service";
import { Shutdown } from "./shutdown";
import { spec } from "./spec";

// claudeBin は PATH から探す claude CLI。起動時にログインシェルの PATH を取り込んでから使う。
const claudeBin = "claude";
// versionTimeoutMs は `claude --version` を待つ上限。
const versionTimeoutMs = 10_000;
// probeTimeoutMs は、使えるコマンドの一覧を取るために起動した claude を待つ上限。
const probeTimeoutMs = 30_000;

// System は利用者の環境に触れるもの。テストでは、利用者のログ・dotfiles・状態の置き場所・claude に触れないよう差し替える。
// startLog はログを始める(始められなければ投げる。起動は止めない)。
// appSupportDir は状態の置き場所(投げたら起動しない)。ghqRoot は `ghq root`(投げたら候補は空)。
// missingTools は、要る道具が無いことを知らせる文を返す(揃っていれば空)。
// hostGit は、サンドボックスの中から鍵を使えないので、署名と push と取得をアプリが代わりにするか(WSL の画面なし版だけ)。
// cli はエージェントを起動するアダプター。checkVersion は claude の版を調べ、違えば warning を返す。
export type System = {
  readonly startLog: () => void;
  readonly importEnv: () => Promise<void>;
  readonly missingTools: () => string[];
  readonly appSupportDir: () => fspath.Abs;
  readonly ghqRoot: () => Promise<fspath.Abs>;
  readonly cli: Adapter;
  readonly checkVersion: (signal: AbortSignal) => Promise<{ warning: string }>;
  readonly hostGit: boolean;
};

// realSystem は本物の System。
export function realSystem(): System {
  return {
    startLog: () => {
      startLog(config.logDir());
    },
    importEnv: () => importEnv(),
    // 手元の画面では知らせない(知らせるのは、道具を利用者が WSL の中に入れる画面なし版だけ)
    missingTools: () => [],
    appSupportDir: () => config.appSupportDir(),
    ghqRoot: (): Promise<fspath.Abs> => new Ghq().root(),
    cli: new ClaudeAdapter(claudeBin),
    checkVersion: (signal) => checkVersion(claudeBin, signal),
    hostGit: false,
  };
}

// Link は、コアを外の相手と結ぶ部品(受け口、つなぐ相手、WSL)。相手は動いているあいだに増減するので、相手ごとではなく部品ごとに 1 つ作る。
// start は窓と手元の接続ができたあとに 1 回呼ぶ。待たない。close は start の前でも、何度でも呼べる。
// stopAccepting は外からの接続を受けるのをやめる。終わり始めたときに、エージェントの停止を待たずに、close より先に呼ぶ。
// どれも投げない(投げてもコアがログに残して続ける)。
export interface Link {
  start(core: Core): void;
  stopAccepting?(): Promise<void>;
  close(): Promise<void>;
}

// Core は組み立てたコア。
// connect は画面を 1 つつなぐ(送り始めるのは Connection の start)。閉じるのは Connection の close で、残りは終わるときに閉じる。
// start は links を始める。shutdown は片づけ。marshal と preparePolicy は、手元の画面だけの受け手(desktop.ts)を作るために出す。
// sessions と publisher はテストで見るために出す。refreshed は投げっぱなしのコマンドの一覧の取り直し(テストで待つ)。
export type Core = {
  readonly sessions: Manager;
  readonly publisher: app.Publisher;
  readonly refreshed: Promise<void>;
  readonly shutdown: Shutdown;
  readonly marshal: (e: unknown) => Promise<ApiErrorBody>;
  readonly preparePolicy: (name: workspace.Name) => Promise<fspath.Abs>;
  connect(client: Client): Connection;
  start(): void;
};

// composeCore は各層を組み立てる。状態の置き場所が分からないか、保存した状態を読めなければ投げる。
// 起動の順: ログ → ログインシェルの環境変数 → 状態の置き場所 → ghq root と filestore.open
// → Manager → ワークスペース → 設定 → タスク → オーケストレーション → importOnce → ソロのタスクを移す
// → 同梱プラグインの設置(待つ。コマンドの一覧の取り直しが pluginDir を使うため)と版の確かめ(待たない)
// → コマンドの一覧の取り直し(投げっぱなし) → サービスと受け手。
export async function composeCore(sys: System, links: readonly Link[] = []): Promise<Core> {
  // 起動を止めない問題は warnings に集めて画面の帯に出す(Finder から開いた .app は、起動に失敗すると画面に何も出さずに終わるため)
  const warnings: string[] = [];
  // このあとの問題をどれも残せるよう、いちばん先に始める
  try {
    sys.startLog();
  } catch (e) {
    warnings.push(`ログをファイルに残せません: ${errorText(e)}`);
  }
  // Finder や Dock から開いた .app でも git、ghq、claude が見つかるよう、最初に取り込む
  await sys.importEnv();
  warnings.push(...sys.missingTools());

  const support = sys.appSupportDir();
  // 置き場所の候補に使う。ghq が無ければ undefined のままにする
  const ghqRoot = await sys.ghqRoot().catch(() => undefined);
  const { store, warning } = filestore.open(support);
  if (warning !== "") warnings.push(warning);
  warnings.push(
    ...unreadableWarnings(
      await store.tasks().unreadable(),
      await store.workspaces().unreadable(),
      await store.workspaces().list(),
      store.statePath(),
    ),
  );
  const pluginDir = support.join("claude-plugin");

  const attachments = new Attachments(support.join("attachments"));
  const dirs = new Dirs();
  // 本体に書く git を包めないとき、サンドボックスを使うワークスペースが 1 つでもあれば失敗にする(素通しにしない)。
  // 使う側と使わない側が同じ本体を共有しうるので、操作ごとの設定でなく、全ワークスペースで見る。一覧を読めなければ Jailer が fail closed。
  // agentPlaces は、本体側で流す git でフック・filter を止める判定に使う、エージェントの書ける場所(全タスクの worktree と専用キャッシュ・一時フォルダ)。
  const git = new Git(
    undefined,
    async () => {
      // 読めないワークスペースが 1 つでもあれば、サンドボックスを使う設定か分からないので安全側(要る)に倒す。
      const ws = store.workspaces();
      const [list, unreadable] = await Promise.all([ws.list(), ws.unreadable()]);
      return unreadable.length > 0 || list.some((w) => w.sandbox);
    },
    async () => [...(await store.tasks().list()).map((t) => t.dir.toString()), ...hostWritable(support)],
    undefined,
    support.join("worktree-base"),
  );
  git.prewarmJail();
  git.sweepStores();
  const host = sys.hostGit ? composeHostGit(support, store.tasks()) : undefined;
  const events = new Publishers();
  // あとからつなぐ画面に渡す返事待ち。接続より先に足し、つなぐまでの分を漏らさない
  const pending = new Pending();
  events.add(pending);
  // Manager → spec → orchestration → Manager の循環は、spec が呼ばれるたびに引くことで遅れて結ぶ
  // oxlint-disable-next-line prefer-const -- 宣言と代入を分けるので const にできない
  let orchestration: OrchestrationService | undefined;
  const sessions = new Manager({
    cli: sys.cli,
    agents: store.tasks(),
    timeline: store.timeline(),
    outbox: store.outbox(),
    publisher: events,
    commands: store.commands(),
    models: store.models(),
    attachments,
    applied: store.applied(),
    contexts: store.contexts(),
    spec: (t, a, signal) =>
      spec(
        t,
        a,
        {
          pluginDir,
          handlers: () => {
            if (orchestration === undefined) throw new Error("オーケストレーションをまだ組み立てていません");
            return orchestration;
          },
          tasks: store.tasks(),
          workspaces: store.workspaces(),
          policies: { read: (dir, s) => dirs.readPolicy(dir, s) },
          attachments,
          gitDirs: { of: (wt, s) => git.gitDirs(wt, s) },
          signing: host?.signing,
        },
        signal,
      ),
    now: () => new Date(),
    newMessageID: () => crypto.randomUUID(),
    // 使用率を取るためだけの claude も、一覧を取るときと同じ指定で起動する
    probe: probeOptions(support, pluginDir),
  });
  const scanner = new Scanner();
  const workspaceService = new WorkspaceService({
    repo: store.workspaces(),
    dirs,
    repos: scanner,
    st: store.settings(),
    ts: store.tasks(),
  });
  const settingsService = new SettingsService({ r: store.settings(), d: dirs, importer: workspaceService });
  const taskService = new TaskService({
    tasks: store.tasks(),
    workspaces: store.workspaces(),
    git,
    hostGit: host?.git,
    dirs,
    stopper: sessions,
    sender: sessions,
    specReviews: workspaceService,
    timeline: store.timeline(),
    outbox: store.outbox(),
    contexts: store.contexts(),
    attachments,
    models: store.models(),
    repos: workspaceService,
    publisher: events,
    newTaskID: task.newID,
    newAgentID: agent.newID,
  });
  orchestration = new OrchestrationService({
    tasks: store.tasks(),
    spawner: taskService,
    sessions,
    timeline: store.timeline(),
    reviews: { required: async (t) => (await store.workspaces().find(t.workspace)).specReview },
    now: () => new Date(),
  });

  // 置き場所が決まる前は、importOnce は何もせず、決まったあとの呼び出しで取り込む
  try {
    await workspaceService.importOnce();
  } catch (e) {
    warnings.push(`既存のワークスペースを取り込めませんでした。次の起動でもう一度試します: ${errorText(e)}`);
  }
  await migrateSolo(warnings, taskService, orchestration);
  installPlugin(warnings, pluginDir, support.join("claude-plugin.manifest.json"));
  // 答えない claude を待って窓が遅れないよう、版の確かめは待たない(reject しない。終え方も待たない)
  const checked = checkClaude(sys, warnings);
  // エージェントを一度も動かしていなくても「/」の候補を出せるよう、プラグインを置いたあとで一覧を取っておく
  const refreshed = refreshCatalog(sys.cli, support, pluginDir, store.commands(), store.models());

  const service = new Service({
    workspaces: workspaceService,
    tasks: taskService,
    sessions,
    orchestration,
    outcomes: new OutcomeService({
      tasks: store.tasks(),
      git,
      gitHub: new GitHub(),
      sessions,
      now: () => new Date(),
    }),
    settings: settingsService,
    attachments: new AttachmentService({ store: attachments, tasks: store.tasks(), newID: attachment.newID }),
    warnings: { list: warnings, ready: checked },
    countRepos: (root) => scanner.count(root),
    suggestedRepoRoot: ghqRoot,
  });
  const marshal = errorMarshaler(settingsService);
  const closing = (): boolean => shutdown.started;
  const shared = coreHandlers(service, marshal, closing);
  const connections = new Set<Connection>();
  // エージェントを止めているあいだも状態を発行するので、接続は stopAll のあとで閉じる
  const shutdown = new Shutdown({
    stopAccepting: async () => {
      await Promise.all(links.map(async (l) => l.stopAccepting?.()));
    },
    stopAll: () => sessions.stopAll(),
    closeConnections: async () => {
      await Promise.allSettled([
        ...links.map(closeLink),
        ...[...connections].map((c) => c.close()),
        host?.signing.close(),
      ]);
    },
    killAll: () => sessions.killAll(),
  });
  const core: Core = {
    sessions,
    publisher: events,
    refreshed,
    shutdown,
    marshal,
    preparePolicy: (name) => workspaceService.preparePolicy(name),
    connect: (client) => {
      const connection: Connection = new Connection({
        client,
        tasks: store.tasks(),
        events,
        waiting: pending.list(),
        shared,
        marshal,
        closing,
        onClose: () => connections.delete(connection),
      });
      connections.add(connection);
      return connection;
    },
    start: () => {
      for (const l of links) startLink(l, core);
    },
  };
  return core;
}

// startLink は l を始める。投げてもログに残し、ほかの部品と手元の画面を止めない。
function startLink(l: Link, core: Core): void {
  try {
    l.start(core);
  } catch (e) {
    console.error("外の相手とつなぐ部品を始められません", { err: errorText(e) });
  }
}

// closeLink は l を閉じる。投げてもログに残す。reject しない。
async function closeLink(l: Link): Promise<void> {
  try {
    await l.close();
  } catch (e) {
    console.error("外の相手とつなぐ部品を閉じられません", { err: errorText(e) });
  }
}

// unreadableWarnings は、保存データが壊れていて表示しないタスクとワークスペースを知らせる文を返す。無ければ空。
// 読めない理由は画面に出さず、ログに残す。
export function unreadableWarnings(
  tasks: readonly task.Unreadable[],
  workspaces: readonly workspace.Unreadable[],
  shown: readonly workspace.Workspace[],
  statePath: fspath.Abs,
): string[] {
  const kept = `記録と作業ファイルは残しています。記録: ${statePath.toString()}`;
  const out: string[] = [];
  if (tasks.length > 0) {
    const names = tasks.map((u) => {
      const name = task.unreadableName(u);
      const label = name === undefined ? "名前の分からないタスク" : `『${name}』`;
      const w = shown.find((x) => x.name.toString() === u.workspace);
      const where = w === undefined ? u.workspace : workspace.displayName(w);
      return where === undefined ? label : `${label}（${where}）`;
    });
    out.push(`保存データが壊れているため、次のタスクを表示していません: ${names.join("、")}。${kept}`);
  }
  if (workspaces.length > 0) {
    const names = workspaces.map((u) => {
      const name = workspace.unreadableName(u);
      return name === undefined ? "名前の分からないワークスペース" : `『${name}』`;
    });
    out.push(
      `保存データが壊れているため、次のワークスペースと中のタスクを表示していません: ${names.join("、")}。${kept}`,
    );
  }
  for (const u of tasks) console.warn("タスクの記録を読めません", { name: u.name, err: u.reason });
  for (const u of workspaces) console.warn("ワークスペースの記録を読めません", { name: u.name, err: u.reason });
  return out;
}

// migrateSolo は今あるソロのタスクをリード付きに移し、移したタスクごとに引き継ぎを溜める(起動はしない)。
// 失敗しても起動は止めず、warnings に足す。移せなかったタスクはソロのまま残るので、次の起動でもう一度試す。
// 引き継ぎを溜められなかったタスクは移したままなので、リードの会話で続けるよう伝え、残りのタスクは続ける。
export async function migrateSolo(
  warnings: string[],
  tasks: { migrateSolo(): Promise<Migration> },
  orchestration: { queueHandoff(t: task.Task): Promise<void> },
): Promise<void> {
  let m: Migration;
  try {
    m = await tasks.migrateSolo();
  } catch (e) {
    warnings.push(`ソロのタスクをリード付きに移せませんでした。次の起動でもう一度試します: ${errorText(e)}`);
    return;
  }
  for (const f of m.failed) {
    warnings.push(
      `タスク ${f.id.toString()} をリード付きに移せませんでした。次の起動でもう一度試します: ${errorText(f.error)}`,
    );
  }
  for (const t of m.migrated) {
    try {
      await orchestration.queueHandoff(t);
    } catch (e) {
      warnings.push(
        `タスク『${t.displayName()}』をリード付きに移しましたが、引き継ぎを溜められませんでした。リードの会話で、続きを指示してください: ${errorText(e)}`,
      );
    }
  }
}

// installPlugin は同梱のプラグインを置く。置けなければ warnings に足す(起動は止めない)。
function installPlugin(warnings: string[], pluginDir: fspath.Abs, manifest: fspath.Abs): void {
  try {
    plugin.install(pluginDir, manifest);
  } catch (e) {
    warnings.push(`同梱プラグインをインストールできませんでした。ガードが効かない可能性があります: ${errorText(e)}`);
  }
}

// checkClaude は claude の版を確かめ、問題を warnings に足してから、集めた警告をログに残す。reject しない。
async function checkClaude(sys: System, warnings: string[]): Promise<void> {
  try {
    const { warning } = await sys.checkVersion(withTimeout(undefined, versionTimeoutMs));
    if (warning !== "") warnings.push(warning);
  } catch (e) {
    warnings.push(`Claude Code（claude）を実行できません。インストールと PATH を確認してください: ${errorText(e)}`);
  }
  for (const w of warnings) console.warn(w);
}

// refreshCatalog は claude を一覧を取るためだけに起動し、取れたコマンドとモデルの一覧を最後の一覧として残す。reject しない。
// 取れなくても起動は止めない(候補は、エージェントが動いたときに届く一覧で出る)。
async function refreshCatalog(
  cli: Adapter,
  cwd: fspath.Abs,
  pluginDir: fspath.Abs,
  commands: CommandStore,
  models: ModelStore,
): Promise<void> {
  let got;
  try {
    got = await cli.catalog(probeOptions(cwd, pluginDir), withTimeout(undefined, probeTimeoutMs));
  } catch (e) {
    console.warn("使えるコマンドの一覧を取れませんでした", { err: errorText(e) });
    return;
  }
  // 取れなかった理由はアダプターがログに残す
  if (got === undefined) return;
  try {
    await commands.saveLast(got.commands);
    await models.saveLast(got.models);
  } catch (e) {
    console.error("コマンドとモデルの一覧を保存できません", { err: errorText(e) });
  }
}

// probeOptions は一覧と使用率を取るためだけに起動するときの指定(cwd と pluginDir だけ。ほかは空)。
function probeOptions(cwd: fspath.Abs, pluginDir: fspath.Abs): StartOptions {
  return {
    cwd,
    systemPrompt: "",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    pluginDir,
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    guard: undefined,
    sandbox: undefined,
    tools: [],
  };
}
