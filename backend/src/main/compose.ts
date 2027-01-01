import { randomBytes } from "node:crypto";
import { Service as AttachmentService } from "../app/attachment/service";
import { Watcher } from "../app/attention/watcher";
// 各層を手で組み立てる。起動の順は compose のコメントに書く。
// Electrobun に触れるもの(Host)と、利用者の環境に触れるもの(System)は引数で受け、テストでは偽物に差し替える。
// 前の版から変えたところ:
// - hook と mcp の入口、ws のソケット、実行ファイルの場所を道具に渡すことは無い(道具とガードはアプリの中で動く)。
// - filestore.open は ghq root を受けない(前の版からの移行が無い)。ghq root は置き場所の候補にだけ使う。
// - 窓は compose のあとで index.ts が作る。start で通知の受け手と見張りを始め、イベントの送り先を結ぶ。
// - 版の確かめ(claude --version)は待たずに窓を出す。警告の欄の要求が、確かめが終わるのを待つ。
import { Publishers } from "../app/events";
import { Service as ExecService } from "../app/exec/service";
import { limitMinutes } from "../app/exec/tools";
import { Service as LaunchService } from "../app/launch/service";
import { Service as OrchestrationService } from "../app/orchestration/service";
import { Service as OutcomeService } from "../app/outcome/service";
import { Service as RemoteService } from "../app/remote/service";
import type { Transport } from "../app/remote/transport";
import { Checker } from "../app/session/checker";
import type { Adapter, StartOptions } from "../app/session/cli";
import { Manager } from "../app/session/manager";
import type { SettingsReader } from "../app/session/repository";
import { Service as SettingsService } from "../app/settings/service";
import { type Migration, Service as TaskService } from "../app/task/service";
import { Service as WorkspaceService } from "../app/workspace/service";
import * as agent from "../domain/agent/agent";
import * as attachment from "../domain/attachment/attachment";
import { ConflictError, errorText } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import * as model from "../domain/model/model";
import * as remote from "../domain/remote/remote";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import { ClaudeAdapter } from "../infra/agent/claude/adapter";
import { checkVersion } from "../infra/agent/claude/version";
import { CodexAdapter } from "../infra/agent/codex/adapter";
import { unavailable as codexUnavailable } from "../infra/agent/codex/available";
import { ExecChecks, hasExec } from "../infra/agent/codex/exec";
import { newOpenGuard } from "../infra/agent/codex/guard";
import { sweepLeftovers } from "../infra/agent/codex/leftovers";
import { Attachments } from "../infra/attachments/attachments";
import { UserSettings } from "../infra/claudesettings/claudesettings";
import * as config from "../infra/config/config";
import { ConfigRoots } from "../infra/configroot/configroot";
import * as filestore from "../infra/filestore/filestore";
import { RemoteDirLock } from "../infra/filestore/remotelock";
import { RemotePeersRepository } from "../infra/filestore/remotepeers";
import { Ghq } from "../infra/ghq/ghq";
import { Git } from "../infra/git/git";
import { GitHub } from "../infra/github/github";
import { Commands, Programs } from "../infra/launch/launch";
import * as plugin from "../infra/plugin/plugin";
import { withTimeout } from "../infra/proc/proc";
import { pcName } from "../infra/remotelink/host";
import { Tls } from "../infra/remotelink/link";
import { Scanner } from "../infra/reposcan/reposcan";
import { importEnv } from "../infra/shellenv/shellenv";
import { saveSvg } from "../infra/svgfile/svgfile";
import { Dirs } from "../infra/workspacedir/workspacedir";
import { errorMarshaler } from "./errors";
import { startLog } from "./log";
import { type Dock, DockBadge, type Notifications, Notifier, requestData } from "./notifier";
import { Publisher, type Send } from "./publisher";
import { type Handlers, handlers } from "./rpc";
import { Service } from "./service";
import { Shutdown } from "./shutdown";
import { spec } from "./spec";

// claudeBin は PATH から探す claude CLI。起動時にログインシェルの PATH を取り込んでから使う。
const claudeBin = "claude";
// versionTimeoutMs は `claude --version` を待つ上限。
const versionTimeoutMs = 10_000;
// checkTimeoutMs は、AI が使えるかの確かめと、コマンドとモデルの一覧の取り直しにかけてよい時間の上限。
const checkTimeoutMs = 30_000;

// Host は Electrobun に触れるもの(実装は electrobun.ts)。
// focused は窓が前にあるか。bringToFront は最小化を戻し、窓を出して前に出す。
// send は画面へメッセージを送る(窓ができる前と閉じたあとは投げてよい。送り出しがログに残して捨てる)。
// pickFolder はフォルダを 1 つだけ選ばせる(取り消したら空の配列)。openExternal は URL を既定のブラウザで開く。
// openPath はファイルを既定のアプリで開く。writeClipboard は文字を OS のクリップボードに置く。
// pickSaveFolder は pickFolder と同じで、「ダウンロード」フォルダから選び始める。
export interface Host {
  readonly notifications: Notifications;
  readonly dock: Dock;
  readonly focused: () => boolean;
  readonly bringToFront: () => void;
  readonly send: Send;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
  readonly openPath: (path: string) => boolean;
  readonly writeClipboard: (text: string) => void;
  readonly pickSaveFolder: () => Promise<string[]>;
}

// System は利用者の環境に触れるもの。テストでは、利用者のログ・dotfiles・状態の置き場所・claude・codex に触れないよう差し替える。
// startLog はログを始める(始められなければ投げる。起動は止めない)。
// appSupportDir は状態の置き場所(投げたら起動しない)。remoteDir は鍵の置き場所(投げたら起動しない。
// 分からなくても守る場所は返し、unavailable があればリモート接続だけを使えない)。ghqRoot は `ghq root`(投げたら候補は空)。
// clis は AI ごとの、エージェントを起動するアダプター。guardDir は Codex の守りの口を置く場所。
// codexUnavailable は、この OS で Codex を使えない理由(使えるなら undefined)。transport は別の PC とつなぐ通信。checkVersion は claude の版を調べ、違えば warning を返す。
export type System = {
  readonly startLog: () => void;
  readonly importEnv: () => Promise<void>;
  readonly appSupportDir: () => fspath.Abs;
  readonly remoteDir: () => config.RemoteDir;
  readonly ghqRoot: () => Promise<fspath.Abs>;
  readonly clis: (guardDir: fspath.Abs) => Readonly<Record<model.AI, Adapter>>;
  readonly codexUnavailable: string | undefined;
  readonly transport: Transport;
  readonly checkVersion: (signal: AbortSignal) => Promise<{ warning: string }>;
};

// realSystem は本物の System。
export function realSystem(): System {
  return {
    startLog: () => {
      startLog(config.logDir());
    },
    importEnv: () => importEnv(),
    appSupportDir: () => config.appSupportDir(),
    remoteDir: () => config.remoteDir(),
    ghqRoot: (): Promise<fspath.Abs> => new Ghq().root(),
    clis: (guardDir) => ({
      claude: new ClaudeAdapter(claudeBin),
      openai: new CodexAdapter(newOpenGuard({ dir: guardDir })),
    }),
    codexUnavailable: codexUnavailable(),
    transport: new Tls(),
    checkVersion: (signal) => checkVersion(claudeBin, signal),
  };
}

// Composed は組み立てたもの。
// handlers は画面の要求の受け手(終わり始めたら断る)。start は窓を作ったあとに呼ぶ。
// sessions と publisher はテストで見るために出す。refreshed は投げっぱなしの、確かめと一覧の取り直しと片付け(テストで待つ)。
export type Composed = {
  readonly handlers: Handlers;
  readonly shutdown: Shutdown;
  readonly sessions: Manager;
  readonly publisher: Publisher;
  readonly refreshed: Promise<void>;
  start(): void;
};

// compose は各層を組み立てる。状態の置き場所が分からないか、保存した状態を読めなければ投げる。
// 起動の順: ログ → ログインシェルの環境変数 → 状態の置き場所と鍵の置き場所 → ghq root と filestore.open → 送り出し(Publisher)
// → 通知とバッジ → 見張り → 起動 → Manager → ワークスペース → リモート接続と設定(オンなら受け付けを始める) → タスク → オーケストレーション → importOnce → ソロのタスクを移す → はみ出した閉じたエージェントを消す(待たない)
// → 同梱プラグインの設置(待つ。コマンドの一覧の取り直しが pluginDir を使うため)と版の確かめ(待たない)
// → コマンドの一覧の取り直し(投げっぱなし。オフの AI では、確かめと一緒に省く)と、Codex の守りの残りの片付け(投げっぱなし) → サービスと受け手。
// 窓は compose のあとで index.ts が作り、attach で窓と画面への送り先を結んでから start を呼ぶ。
export async function compose(
  host: Host,
  sys: System,
  // テストだけが渡す(一覧だけを扱う版の相手をまねる)
  operations: readonly remote.Operation[] = remote.operations,
): Promise<Composed> {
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

  const support = sys.appSupportDir();
  // dir と others はエージェントから守る場所。鍵を置けないときも、守りは掛ける。開くのは自分の dir だけ
  const { dir: remoteDir, others, unavailable } = sys.remoteDir();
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
  const pluginDirs = { claude: support.join("claude-plugin"), openai: support.join("codex-plugin") };
  // ソケットのパスに上限(macOS は 103 バイト)があるので、短い名前にする
  const guardDir = support.join("cx");
  const clis = sys.clis(guardDir);
  // 一覧と使用率を取るためだけの起動は、どちらも同じ指定にする
  const probes = { claude: probeOptions(support, pluginDirs.claude), openai: probeOptions(support, pluginDirs.openai) };

  const attachments = new Attachments(support.join("attachments"));
  const dirs = new Dirs();
  const git = new Git();
  const configRootsDir = support.join("config-roots");
  const configRoots = new ConfigRoots(configRootsDir);
  // 窓は compose のあとで作る。送り先は start で結ぶので、それより前のイベントは捨てる
  const publisher = new Publisher();
  const notifier = new Notifier({
    notifications: host.notifications,
    onOpen: (r) => {
      host.bringToFront();
      host.send("attentionOpen", requestData(r));
    },
    // ポップアップは画面がもう出しているので、窓を前に出すだけ
    onOpenRemote: () => host.bringToFront(),
  });
  const badge = new DockBadge(host.dock);
  const watcher = new Watcher({ tasks: store.tasks(), notifier, badge, focused: host.focused });
  // Manager → spec → orchestration → Manager の循環は、spec が呼ばれるたびに引くことで遅れて結ぶ
  // oxlint-disable-next-line prefer-const -- 宣言と代入を分けるので const にできない
  let orchestration: OrchestrationService | undefined;
  const launches = new LaunchService({
    tasks: store.tasks(),
    approvals: store.launches(),
    programs: new Programs(),
  });
  const execs = new ExecService({
    tasks: store.tasks(),
    settings: new UserSettings(),
    checks: new ExecChecks(support),
    programs: new Commands(),
    limitMs: limitMinutes * 60_000,
  });
  const sessions = new Manager({
    clis,
    agents: store.tasks(),
    settings: store.settings(),
    timeline: store.timeline(),
    outbox: store.outbox(),
    // remoteService は sessions を読むので後で作る。発行はエージェントが動いてからなので、呼ぶ時点ではもうある
    publisher: new Publishers([publisher, watcher, { publish: (e) => remoteService.publish(e) }]),
    commands: store.commands(),
    models: store.models(),
    attachments,
    applied: store.applied(),
    contexts: store.contexts(),
    configRoots,
    spec: (t, a, signal) =>
      spec(
        t,
        a,
        {
          pluginDirs,
          secrets: [remoteDir, ...others],
          handlers: () => {
            if (orchestration === undefined) throw new Error("オーケストレーションをまだ組み立てていません");
            return orchestration;
          },
          launches,
          execs: hasExec ? execs : undefined,
          tasks: store.tasks(),
          workspaces: store.workspaces(),
          policies: { read: (dir, s) => dirs.readPolicy(dir, s) },
          attachments,
          gitDirs: { of: (wt, s) => git.gitDirs(wt, s) },
          configRoots: { root: configRootsDir, dir: (id) => configRoots.dir(id) },
        },
        signal,
      ),
    now: () => new Date(),
    newMessageID: () => crypto.randomUUID(),
    probes,
  });
  const scanner = new Scanner();
  const workspaceService = new WorkspaceService({
    repo: store.workspaces(),
    dirs,
    repos: scanner,
    st: store.settings(),
    ts: store.tasks(),
  });
  const remoteService = new RemoteService({
    transport: sys.transport,
    catalog: {
      workspaces: () => store.workspaces().list(),
      tasks: () => store.tasks().list(),
      status: (id) => sessions.status(id),
      timeline: (id) => sessions.timeline(id),
      send: async (id, m) => {
        if (orchestration === undefined) throw new Error("オーケストレーションをまだ組み立てていません");
        return orchestration.sendFromPeer(id, m);
      },
      hasMessage: (id, messageID) => sessions.hasMessage(id, messageID),
    },
    publisher,
    now: () => new Date(),
    // 接続コードの合言葉の元なので、暗号用の乱数にする
    random: (bytes) => randomBytes(bytes),
    name: pcName(),
    operations,
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    focused: host.focused,
    notify: (id) => notifier.notifyRemote(id),
    unavailable,
    repository: new RemotePeersRepository(remoteDir),
    // 錠の実体は、終わるまで remoteService が持ち続ける(消えると、GC で錠が黙って外れる)
    lock: new RemoteDirLock(remoteDir),
  });
  const checker = new Checker({
    clis,
    probes,
    place: (ai) => {
      // Claude のものは起動のときに置く
      if (ai === "claude") return;
      try {
        plugin.installCodex(pluginDirs.openai, support.join("codex-plugin.manifest.json"));
      } catch (cause) {
        throw new ConflictError(`Codex に渡すスキルを置けません: ${errorText(cause)}`, { cause });
      }
    },
    commands: store.commands(),
    models: store.models(),
    timeoutMs: checkTimeoutMs,
  });
  const settingsService = new SettingsService({
    r: store.settings(),
    remote: store.remote(),
    remoteSwitch: remoteService,
    d: dirs,
    importer: workspaceService,
    models: store.models(),
    checker,
    stopper: sessions,
    // taskService は後で作る。呼ばれるのは画面が動いてからなので、もうある
    sweepClosed: () => taskService.sweepClosed(),
  });
  // オフ(初期値)なら始めない。始めても、鍵は作らない(覚えた相手がいれば、待ち受けるかつなぎに行く)
  if (await settingsService.remoteEnabled()) remoteService.start();
  const taskService = new TaskService({
    tasks: store.tasks(),
    workspaces: store.workspaces(),
    git,
    dirs,
    stopper: sessions,
    talks: sessions,
    settings: store.settings(),
    launches: {
      stopTask: async (id) => {
        await Promise.all([launches.stopTask(id), execs.stopTask(id)]);
      },
      stopWorktree: async (dir) => {
        await Promise.all([launches.stopWorktree(dir), execs.stopWorktree(dir)]);
      },
      isRunning: (dir) => launches.isRunning(dir) || execs.isRunning(dir),
    },
    sender: sessions,
    specReviews: workspaceService,
    timeline: store.timeline(),
    outbox: store.outbox(),
    contexts: store.contexts(),
    attachments,
    configRoots,
    models: store.models(),
    repos: workspaceService,
    publisher: new Publishers([publisher, remoteService]),
    now: () => new Date(),
    newTaskID: task.newID,
    newAgentID: agent.newID,
  });
  orchestration = new OrchestrationService({
    tasks: store.tasks(),
    spawner: taskService,
    sessions,
    timeline: store.timeline(),
    reviews: { required: async (t) => (await store.workspaces().find(t.workspace)).specReview },
    settings: store.settings(),
    models: store.models(),
    now: () => new Date(),
  });

  // 置き場所が決まる前は、importOnce は何もせず、決まったあとの呼び出しで取り込む
  try {
    await workspaceService.importOnce();
  } catch (e) {
    warnings.push(`既存のワークスペースを取り込めませんでした。次の起動でもう一度試します: ${errorText(e)}`);
  }
  await migrateSolo(warnings, taskService, orchestration);
  // worktree を消し終えるまで窓を待たせない(投げない)
  void taskService.sweepClosed();
  installPlugin(warnings, pluginDirs.claude, support.join("claude-plugin.manifest.json"));
  // 答えない CLI を待って窓が遅れないよう、確かめは待たない(reject しない。終え方も待たない)
  const ais = await enabledAIs(store.settings());
  const checked = checkWarnings(sys, warnings, ais.includes("claude"));
  // Codex が使えない理由は、分かったときに足す。ほかの警告を遅らせないよう、checked では待たない(画面が取り直して出す)
  const codex = ais.includes("openai") ? checker.check("openai") : Promise.resolve();
  const codexChecked = Promise.allSettled([codex, checked]).then(([r]) => {
    if (r.status === "fulfilled") return;
    const warning = errorText(r.reason);
    console.warn(warning);
    warnings.push(warning);
  });
  // エージェントを一度も動かしていなくても「/」の候補を出せるよう、プラグインを置いたあとで一覧を取っておく。
  // 取れなくても起動は止めない(候補は、エージェントが動いたときに届く一覧で出る)
  const claude = ais.includes("claude") ? checker.check("claude") : Promise.resolve();
  const refreshed = Promise.all([
    claude.catch((e: unknown) => console.warn("使えるコマンドの一覧を取れませんでした", { err: errorText(e) })),
    codexChecked,
    sweepLeftovers(guardDir, new Date()),
  ]).then(() => {});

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
    codexUnavailable: sys.codexUnavailable ?? "",
    remote: remoteService,
    attachments: new AttachmentService({ store: attachments, tasks: store.tasks(), newID: attachment.newID }),
    attention: watcher,
    warnings: { list: warnings, ready: checked },
    countRepos: (root) => scanner.count(root),
    suggestedRepoRoot: ghqRoot,
    pickFolder: host.pickFolder,
    openExternal: host.openExternal,
    openPath: host.openPath,
    writeClipboard: host.writeClipboard,
    pickSaveFolder: host.pickSaveFolder,
    saveSvg,
  });
  // エージェントを止めているあいだも状態を発行するので、見張りと送り先は stopAll のあとで外す
  const shutdown = new Shutdown({
    stopRemote: () => remoteService.close(),
    // エージェントを先に止める(止める途中に、また起動させない)
    stopAll: async () => {
      await sessions.stopAll();
      await Promise.all([launches.stopAll(), execs.stopAll()]);
    },
    settleRemote: () => remoteService.settled(),
    closeWatcher: () => watcher.close(),
    disconnect: () => publisher.disconnect(),
    killAll: () => {
      sessions.killAll();
      launches.killAll();
      execs.killAll();
    },
  });
  return {
    handlers: handlers(service, errorMarshaler(settingsService), () => shutdown.started),
    shutdown,
    sessions,
    publisher,
    refreshed,
    start: () => {
      publisher.connect(host.send);
      notifier.start();
      watcher.start();
    },
  };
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

// enabledAIs は設定でオンの AI を返す。読めなければ、起動を止めずに、ログに残して Claude だけがオンとして扱う。
async function enabledAIs(r: SettingsReader): Promise<readonly model.AI[]> {
  try {
    return (await r.load()).ai.enabled();
  } catch (e) {
    console.warn("AI の設定を読めないので、Claude をオンとして扱います", { err: errorText(e) });
    return ["claude"];
  }
}

// checkWarnings は claude がオンなら版を確かめ、問題を warnings に足してから、集めた警告をログに残す。reject しない。
async function checkWarnings(sys: System, warnings: string[], claude: boolean): Promise<void> {
  try {
    const { warning } = claude ? await sys.checkVersion(withTimeout(undefined, versionTimeoutMs)) : { warning: "" };
    if (warning !== "") warnings.push(warning);
  } catch (e) {
    warnings.push(`Claude Code（claude）を実行できません。インストールと PATH を確認してください: ${errorText(e)}`);
  }
  for (const w of warnings) console.warn(w);
}

// probeOptions は一覧と使用率を取るためだけに起動するときの指定(cwd と pluginDir だけ。ほかは空)。
function probeOptions(cwd: fspath.Abs, pluginDir: fspath.Abs): StartOptions {
  return {
    cwd,
    systemPrompt: "",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir,
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    // モデルに道具を使わせない起動なので、塞ぐ所は要らない
    hidden: [],
    guard: undefined,
    sandbox: undefined,
    tools: [],
  };
}
