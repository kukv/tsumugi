// tsumugi がエージェントを止めたとき、CLI が動かしていたコマンドが残るかを、本物の codex と claude で見る。合否は付けず、見えたことを表に出すだけ。
//   cd backend && bun scripts/orphan-probe.ts codex|claude    # CI が macOS と Windows で流す。サンドボックスの中では動かない
// モデルの代わりに手元の偽の API が、決めたコマンドを 1 つ呼ばせる(ログインも利用枠も使わない)。ホームと設定の置き場所は一時フォルダに向ける。
// コマンドの生死は、コマンドが書き足す印のファイルが伸びるかで見る(Windows の Git Bash の pid は OS のものと違うため)。
// コマンドは止めの印のファイルを見るか lifeSec がたてば自分から終わる。止めるのは、自分が起こした CLI とその子孫だけ。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Process, StartOptions } from "../src/app/session/cli";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import { CodexAdapter } from "../src/infra/agent/codex/adapter";
import { newOpenGuard } from "../src/infra/agent/codex/guard";
import { gitBash } from "../src/infra/agent/gitbash";
import { type GroupOptions, type GroupProcess, run, spawnGroup } from "../src/infra/proc/proc";
import { fakeApi as fakeClaude } from "./claude-import-probe-judge";
import { type Call, fakeApi as fakeCodex, listen, log, modelNames } from "./codex-common";

const onWindows = process.platform === "win32";
const fakeKey = "tsumugi-probe-not-a-real-key";
const lifeSec = 120;
// 止めたあとに、残っているかを見るまでの時間(ミリ秒)。
const lateMs = 13_000;

type Stop = "stop(5000)" | "stop(30000)" | "試作";
const commands = ["長いだけ", "SIGTERM を無視"] as const;
const states = ["ターンの途中", "裏に残してターンが終わったあと"] as const;
type Case = {
  readonly stop: Stop;
  readonly command: (typeof commands)[number] | "なし";
  readonly state: (typeof states)[number];
};

// prototype は直し方の試作。CLI(root)の子孫だと確かめたものだけを止める。同期で、かかった内訳を返す。
// macOS: root のグループを止めて(SIGSTOP)子孫が増えないようにし、親をたどって、子孫とそのグループを SIGKILL する。
// Windows: taskkill /T の前に Git Bash の ps を控え、taskkill が止めたものの、Git Bash の中だけで分かる子孫も止める
// (Git Bash の exec は途中のプロセスを挟んで終わるので、Windows の親子がそこで切れる)。
function prototype(root: number): string {
  const began = Date.now();
  const lap = () => `${Date.now() - began}ms`;
  if (!onWindows) {
    process.kill(-root, "SIGSTOP");
    const r = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 2000 });
    const rows = r.stdout.split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    const listed = lap();
    const found = new Set([root]);
    for (let n = 0; n !== found.size;) {
      n = found.size;
      for (const [pid = 0, ppid = 0] of rows) if (pid > 1 && found.has(ppid)) found.add(pid);
    }
    const targets = rows.flatMap(([pid = 0, , pgid = 0]) =>
      !found.has(pid) || pid === root || pgid === root ? [] : [pid === pgid ? -pid : pid],
    );
    for (const t of [...targets, -root]) {
      try {
        process.kill(t, "SIGKILL");
      } catch {
        // もう居ない
      }
    }
    return `一覧 ${listed} 全部 ${lap()} 対象 ${targets.join(",")}`;
  }
  const opts = { encoding: "utf8", timeout: 5000, windowsHide: true } as const;
  const system = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe");
  const ps = path.join(path.dirname(gitBash()), "..", "usr", "bin", "ps.exe");
  const list = spawnSync(ps, ["-el"], opts);
  const listed = lap();
  const rows = (list.stdout ?? "").split(/\r?\n/).flatMap((l) => {
    const m = /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/.exec(l);
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), win: Number(m[3]) }];
  });
  const killed = spawnSync(system, ["/T", "/F", "/PID", String(root)], opts);
  const first = lap();
  const wins = new Set([...`${killed.stdout}${killed.stderr}`.matchAll(/\d+/g)].map((m) => Number(m[0])));
  wins.delete(process.pid);
  const found = new Set(rows.filter((r) => wins.has(r.win)).map((r) => r.pid));
  for (let n = 0; n !== found.size;) {
    n = found.size;
    for (const r of rows) if (r.ppid > 1 && found.has(r.ppid)) found.add(r.pid);
  }
  const rest = rows.filter((r) => found.has(r.pid) && !wins.has(r.win)).map((r) => r.win);
  if (rest.length > 0) spawnSync(system, ["/T", "/F", ...rest.flatMap((w) => ["/PID", String(w)])], opts);
  log.push(`ps -el:\n${list.stdout}${list.stderr}`, `taskkill:\n${killed.stdout}${killed.stderr}`);
  return `一覧 ${listed} taskkill ${first} 全部 ${lap()} 対象 ${rest.join(",")}`;
}

// beat.sh <印のファイル> <止めの印> <ignore か plain>
const beat = `[ "$3" = ignore ] && trap '' TERM HUP INT
i=0
while [ $i -lt ${lifeSec * 4} ] && [ ! -e "$2" ]; do i=$((i+1)); echo $i >> "$1"; sleep 0.25; done
`;

const sizeOf = (file: string) => (existsSync(file) ? statSync(file).size : 0);

// growing は、file が 1.5 秒のあいだに伸びたか。
async function growing(file: string): Promise<boolean> {
  const before = sizeOf(file);
  await Bun.sleep(1500);
  return sizeOf(file) > before;
}

type Row = { readonly pid: number; readonly ppid: number; readonly line: string };

// processes は OS のプロセスの一覧(読むだけ)。macOS の line は pid・親・グループ・コマンド。
async function processes(): Promise<Row[]> {
  const r = onWindows
    ? await run("powershell", [
        "-NoProfile",
        "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) - $($_.Name) $($_.CommandLine)" }',
      ])
    : await run("ps", ["-axww", "-o", "pid=,ppid=,pgid=,command="]);
  return r.stdout.split(/\r?\n/).flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s/.exec(l);
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), line: l.trim().slice(0, 170) }];
  });
}

// treeOf は root の子孫。
function treeOf(rows: readonly Row[], root: number): Row[] {
  return rows.filter((r) => r.ppid === root && r.pid !== root).flatMap((r) => [r, ...treeOf(rows, r.pid)]);
}

type Agent = { readonly p: Process; readonly root: () => number | undefined; readonly close: () => Promise<void> };
type Opener = (base: string, command: string, c: Case, kills: string[]) => Promise<Agent>;

// watched は spawnGroup と同じに起こし、kill と killSync が呼ばれたことを kills に残す。
function watched(cmd: string, args: readonly string[], opts: GroupOptions, kills: string[]): GroupProcess {
  const p = spawnGroup(cmd, args, opts);
  const kill = p.kill.bind(p);
  const killSync = p.killSync.bind(p);
  p.kill = (sig) => {
    kills.push(`kill(${sig ?? ""})`);
    return kill(sig);
  };
  p.killSync = () => {
    kills.push("killSync");
    killSync();
  };
  return p;
}

async function workspace(base: string, env: Record<string, string>): Promise<StartOptions> {
  const at = (...p: string[]) => path.join(base, ...p);
  const abs = (...p: string[]) => fspath.newAbs(at(...p));
  for (const d of ["repo", "secret", "task", "copies", "plugin/.claude-plugin"]) mkdirSync(at(d), { recursive: true });
  writeFileSync(at("plugin", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "probe" }));
  writeFileSync(at("gitconfig"), "[user]\n\tname = probe\n\temail = probe\n");
  const gitEnv = { GIT_CONFIG_GLOBAL: at("gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["commit", "-q", "--allow-empty", "-m", "init"],
    ["worktree", "add", "-q", "-b", "probe", at("task", "wt")],
  ]) {
    const r = await run("git", ["-C", at("repo"), ...args], { env: gitEnv });
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  const worktree = abs("task", "wt");
  writeFileSync(at("task", "wt", "beat.sh"), beat);
  const secrets = [abs("secret")] as const;
  return {
    cwd: worktree,
    systemPrompt: "",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir: abs("plugin"),
    env: Object.entries({ ...gitEnv, ...env }).map(([k, v]) => `${k}=${v}`),
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    hidden: [],
    guard: { kind: "agent", worktree, taskDir: abs("task"), approved: async () => true, secrets },
    sandbox: sandbox.forAgent({
      worktree,
      own: { gitDir: abs("repo", ".git", "worktrees", "wt"), commonDir: abs("repo", ".git") },
      repoDir: abs("repo"),
      copies: abs("copies"),
      copyGitDir: abs("repo", ".git", "worktrees", "copy"),
      secrets,
    }),
    tools: [],
  };
}

const openCodex =
  (modelName: string): Opener =>
  async (base, command, c, kills) => {
    // yield_time_ms を過ぎると、Codex はコマンドを裏に残してモデルに返す
    const extra = { yield_time_ms: c.state === "ターンの途中" ? 30_000 : 1000 };
    const api = fakeCodex(new Map<string, Call>([["beat", { kind: "shell", value: command, extra }]]));
    await listen(api.server, 0);
    const home = path.join(base, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      path.join(home, "config.toml"),
      `model = "${modelName}"
model_provider = "probe"
approval_policy = "on-request"
approvals_reviewer = "user"

[features]
plugins = false

[model_providers.probe]
name = "probe"
base_url = "http://127.0.0.1:${(api.server.address() as AddressInfo).port}/v1"
wire_api = "responses"
env_key = "PROBE_KEY"
`,
    );
    const env: Record<string, string> = { CODEX_HOME: home, PROBE_KEY: fakeKey };
    for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";
    const opts = await workspace(base, env);
    let root: number | undefined;
    const adapter = new CodexAdapter(
      newOpenGuard({ dir: fspath.newAbs(path.join(base, "cx")) }),
      "codex",
      (cmd, args, o) => {
        const p = watched(cmd, args, o, kills);
        root = p.pid;
        return p;
      },
    );
    const p = await adapter.start({
      ...opts,
      choice: new model.Choice({ ai: "openai", model: undefined, effort: "" }),
    });
    return {
      p,
      root: () => root,
      close: async () => {
        if (api.missing.size > 0) console.log(`  道具がありません: ${[...api.missing].join(" / ")}`);
        api.server.close();
        api.server.closeAllConnections();
      },
    };
  };

// isolateClaude は、claude に渡る環境変数をこのプロセスごと入れ替える(ログインや鍵になりうるものを渡さない)。
function isolateClaude(root: string): void {
  const keep = /^(path|lang|systemroot|systemdrive|windir|comspec|pathext|programfiles|programdata)$/i;
  for (const k of Object.keys(process.env)) if (!keep.test(k)) delete process.env[k];
  const at = (...p: string[]) => path.join(root, ...p);
  for (const d of ["home", "config", "tmp"]) mkdirSync(at(d), { recursive: true });
  const proxy = "http://127.0.0.1:9";
  Object.assign(process.env, {
    HOME: at("home"),
    USERPROFILE: at("home"),
    APPDATA: at("home", "AppData", "Roaming"),
    LOCALAPPDATA: at("home", "AppData", "Local"),
    TMPDIR: at("tmp"),
    TEMP: at("tmp"),
    TMP: at("tmp"),
    CLAUDE_CODE_TMPDIR: at("tmp"),
    CLAUDE_CONFIG_DIR: at("config"),
    ANTHROPIC_API_KEY: fakeKey,
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: "127.0.0.1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
    ...(onWindows ? {} : { SHELL: "/bin/bash" }),
  });
}

const openClaude: Opener = async (base, command, c, kills) => {
  const background = c.state === "ターンの途中" ? {} : { run_in_background: true };
  const api = fakeClaude({
    key: fakeKey,
    marks: [],
    steps: [[{ id: "toolu_beat", name: "Bash", input: { command, ...background } }]],
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => api.handle(req) });
  const opts = await workspace(base, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}` });
  let root: number | undefined;
  const adapter = new ClaudeAdapter("claude", (o) => {
    const p = watched(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal }, kills);
    root = p.pid;
    return p;
  });
  const p = await adapter.start(await adapter.prepare(opts));
  return { p, root: () => root, close: () => server.stop(true) };
};

// one は 1 つの組を流し、見えたことを 1 行で返す。
async function one(name: string, base: string, c: Case, open: Opener): Promise<string> {
  const title = `${name} | ${c.state} | ${c.command} | ${c.stop}`;
  const out = [`\n== ${title}`];
  const kills: string[] = [];
  const mark = path.join(base, "task", "wt", "beat.txt");
  const quit = path.join(base, "task", "wt", "quit");
  let agent: Agent | undefined;
  try {
    agent = await open(base, `bash beat.sh beat.txt quit ${c.command === "長いだけ" ? "plain" : "ignore"}`, c, kills);
    const { p } = agent;
    let ended = false; // ターンが終わったか
    void (async () => {
      for await (const e of p.events()) {
        out.push(`  [記録] ${JSON.stringify(e).slice(0, 300)}`);
        if (e.kind === "permission_request") await p.respondPermission(e.requestID, true, e.input, "");
        if (e.kind === "turn_end") ended = true;
      }
    })();
    await p.sendUser(c.command === "なし" ? "CASE:none" : "CASE:beat", [], "");
    const wantEnd = c.state !== "ターンの途中";
    const until = Date.now() + 45_000;
    while (Date.now() < until && !((c.command === "なし" || sizeOf(mark) > 0) && ended === wantEnd))
      await Bun.sleep(100);

    // コマンドが動いていて、状態も狙いどおりのときだけ数える
    const isRunning = c.command === "なし" || (await growing(mark));
    const before = await processes();
    const root = agent.root();
    const tree = root === undefined ? [] : treeOf(before, root);
    out.push(`  止める前(CLI は ${root}):`, ...tree.map((r) => `    ${r.line}`));
    if (!isRunning || ended !== wantEnd) {
      return `${title} | 無効(印${isRunning ? "あり" : "なし"}、ターンの終わり${ended ? "あり" : "なし"})`;
    }

    kills.length = 0;
    const at = Date.now();
    let detail = "";
    if (c.stop === "試作") detail = root === undefined ? "" : ` | ${prototype(root)}`;
    else await p.stop(c.stop === "stop(5000)" ? 5000 : 30_000);
    const took = Date.now() - at;
    const soon = await growing(mark);
    await Bun.sleep(lateMs);
    const late = await growing(mark);
    // 止める前に CLI の子孫だったもののうち、まだ居るもの(pid の使い回しと見分けるため、行が同じものだけ。親は変わりうる)
    const tail = (r: Row) => r.line.split(/\s+/).slice(2).join(" ");
    const after = await processes();
    const left = tree.filter((t) => after.some((a) => a.pid === t.pid && tail(a) === tail(t)));
    out.push("  止めたあとに残ったもの:", ...left.map((r) => `    ${r.line}`));
    const how = kills.length === 0 ? "なし" : kills.join(",");
    return `${title} | ${took}ms | kill: ${how} | 直後: ${soon ? "動いている" : "止まった"} | ${Math.round(lateMs / 1000)} 秒後: ${late ? "残った" : "残らない"} | 残ったプロセス ${left.length}${detail}`;
  } catch (e) {
    return `${title} | 無効(${String(e)})`;
  } finally {
    if (existsSync(path.dirname(quit))) writeFileSync(quit, "");
    agent?.p.kill();
    await agent?.close();
    console.log(out.join("\n"));
  }
}

const target = process.argv[2];
if (target !== "codex" && target !== "claude") throw new Error("codex か claude を渡してください");
const cases: Case[] = [
  ...(target === "codex"
    ? [{ stop: "stop(5000)", command: "なし", state: "裏に残してターンが終わったあと" } as const]
    : []),
  ...(target === "codex" && onWindows ? (["stop(30000)", "試作"] as const) : (["試作"] as const)).flatMap((stop) =>
    states.flatMap((state) => commands.map((command): Case => ({ stop, command, state }))),
  ),
];
// macOS では、Codex のサンドボックスが書き込みを許す一時ディレクトリを避ける
const parent = onWindows ? tmpdir() : path.join(homedir(), "Library", "Caches");
const root = realpathSync.native(mkdtempSync(path.join(parent, "top-")));
if (target === "claude") isolateClaude(root);
const lanes: (readonly [string, Opener])[] =
  target === "codex" ? modelNames.map((n) => [`codex ${n}`, openCodex(n)] as const) : [["claude", openClaude]];
const rows = await Promise.all(
  lanes.map(async ([name, open], lane) => {
    const got: string[] = [];
    for (const [i, c] of cases.entries()) got.push(await one(name, path.join(root, `${lane}${i}`), c, open));
    return got;
  }),
);
if (rows.flat().some((r) => /無効|残った \|/.test(r))) console.log(`\n== 詳しい記録\n${log.join("\n").slice(-60_000)}`);
console.log(`\n== 結果(${process.platform})\n${rows.flat().join("\n")}`);
try {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
} catch (e) {
  console.log(`一時フォルダを消せません: ${String(e)}`);
}
process.exit(0);
