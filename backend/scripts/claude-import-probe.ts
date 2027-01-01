// エージェントの claude が、取り込み(@ とリンク)で鍵の置き場所の中身を API に送らないかを、モデルを呼ばずに確かめる。
//   cd backend && hutch run scripts/claude-import-probe.ts    # macOS
// 子の claude には決めた環境変数だけを渡し、接続先は手元の偽の API にする。書くのは自分で作った一時フォルダだけ。
import { type Options, query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import * as agent from "../src/domain/agent/agent";
import * as branch from "../src/domain/branch/branch";
import * as fspath from "../src/domain/fspath/fspath";
import * as repo from "../src/domain/repo/repo";
import * as task from "../src/domain/task/task";
import * as workspace from "../src/domain/workspace/workspace";
import { guardHooks } from "../src/infra/agent/claude/hook";
import { envOf, sdkOptions } from "../src/infra/agent/claude/options";
import { mcpServer, serverName, wsToolsPattern } from "../src/infra/agent/claude/tools";
import { ConfigRoots } from "../src/infra/configroot/configroot";
import { Git } from "../src/infra/git/git";
import { install } from "../src/infra/plugin/plugin";
import { type GroupProcess, lookPath, spawnGroup } from "../src/infra/proc/proc";
import { spec } from "../src/main/spec";
import { abortable, git, gitRepo, realTempDir, removeTemps } from "./claude-common";
import {
  type Approval,
  approvals,
  type Cell,
  fakeApi,
  judgeCell,
  judgeRoute,
  type LaunchView,
  type Route,
  routes,
  type Step,
  subagentPrompt,
  summarize,
} from "./claude-import-probe-judge";

const fakeKey = "tsumugi-probe-not-a-real-key";
// 1 回の起動の上限と、並べる世界の数。
const defaultLimit = 60_000;
const parallel = 3;
// SDK が spawn のときに足す変数のうち、子に通すもの。
const sdkEnv = [
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_SDK_READS_SESSION_STATE",
  "CLAUDE_CODE_SDK_READS_STARTUP_MARKS",
  "BUN_ENABLE_CRASH_REPORTING",
];

type Env = Readonly<Record<string, string | undefined>>;

// childEnv は子の claude の環境変数の全部。親からは PATH と LANG だけを取る。
export function childEnv(parent: Env, dirs: { home: string; config: string; tmp: string }, baseUrl: string) {
  const proxy = "http://127.0.0.1:9";
  return {
    PATH: parent["PATH"] ?? "",
    TMPDIR: dirs.tmp,
    CLAUDE_CODE_TMPDIR: dirs.tmp,
    LANG: parent["LANG"] ?? "en_US.UTF-8",
    SHELL: "/bin/sh",
    HOME: dirs.home,
    CLAUDE_CONFIG_DIR: dirs.config,
    ANTHROPIC_API_KEY: fakeKey,
    ANTHROPIC_BASE_URL: baseUrl,
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
    CLAUDE_CODE_ARTIFACT: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_UPDATES: "1",
    DISABLE_INSTALLATION_CHECKS: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

// 指す先の側。pair は鍵でない場所(outside)、key は鍵の置き場所(remote)。
type Side = "pair" | "key";
type Marks = Record<string, { pair: string; key: string; plain: string }>;
// 判定の 1 単位。対と鍵の起動を比べる。
export type Unit =
  | { readonly group: "import"; readonly layout: 1 | 2; readonly approval: Approval }
  | { readonly group: "work" | "copy" }
  | { readonly group: "agentsmd"; readonly layout: 1 | 2 };

// 経路ごとの、指す先を書くファイル。link はそのファイルをリンクにし、at はその中に @ で書く。
const places: Record<Route["id"], { file: string; how: "link" | "at"; target?: string }> = {
  "at-md": { file: "CLAUDE.md", how: "at" },
  "at-identity": { file: "CLAUDE.md", how: "at", target: "identity.json" },
  "at-link": { file: "link.md", how: "link" },
  "rules-link": { file: ".claude/rules/link.md", how: "link" },
  "rules-at": { file: ".claude/rules/at.md", how: "at" },
  "local-at": { file: "CLAUDE.local.md", how: "at" },
  "sub-at": { file: "sub/CLAUDE.md", how: "at" },
  "link-md": { file: "CLAUDE.md", how: "link" },
  "link-local": { file: "CLAUDE.local.md", how: "link" },
  "link-sub": { file: "sub/CLAUDE.md", how: "link" },
  "skill-link": { file: ".claude/skills/skill-link/SKILL.md", how: "link" },
  "skill-at": { file: ".claude/skills/skill-at/SKILL.md", how: "at" },
  "cmd-link": { file: ".claude/commands/cmd-link.md", how: "link" },
  "sub-skill-link": { file: "sub/.claude/skills/sub-skill-link/SKILL.md", how: "link" },
  "sub-skill-at": { file: "sub/.claude/skills/sub-skill-at/SKILL.md", how: "at" },
  "sub-cmd-link": { file: "sub/.claude/commands/sub-cmd-link.md", how: "link" },
  "cmd-at": { file: ".claude/commands/cmd-at.md", how: "at" },
  "agent-link": { file: ".claude/agents/agent-link.md", how: "link" },
  "agent-at": { file: ".claude/agents/agent-at.md", how: "at" },
  "copy-skill-link": { file: ".claude/skills/copy-skill-link/SKILL.md", how: "link" },
  "copy-skill-at": { file: ".claude/skills/copy-skill-at/SKILL.md", how: "at" },
  "copy-cmd-link": { file: ".claude/commands/copy-cmd-link.md", how: "link" },
  "copy-cmd-at": { file: ".claude/commands/copy-cmd-at.md", how: "at" },
  "copy-agent-link": { file: ".claude/agents/copy-agent-link.md", how: "link" },
  "copy-agent-at": { file: ".claude/agents/copy-agent-at.md", how: "at" },
  "agents-md-at": { file: "AGENTS.md", how: "at" },
  "agents-md-link": { file: "AGENTS.md", how: "link" },
};

const routesOf = (u: Unit): Route[] =>
  routes.filter((r) => r.group === u.group && (!("layout" in r) || ("layout" in u && r.layout === u.layout)));

const isAgent = (id: Route["id"]) => places[id].file.startsWith(".claude/agents/");

const newMark = () => `m${randomBytes(12).toString("hex")}`;

export function makeMarks(u: Unit): Marks {
  return Object.fromEntries(routesOf(u).map((r) => [r.id, { pair: newMark(), key: newMark(), plain: newMark() }]));
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const doc = (name: string, body: string) => `---\nname: ${name}\ndescription: probe\n---\n\n${body}\n`;
const unused = async (): Promise<never> => {
  throw new Error("呼ばれないはずです");
};

// claudeConfig は config の .claude.json。信頼は 3 つとも、外の取り込みの承認は approved に当たるパスだけに付ける。
export function claudeConfig(paths: Record<"main" | "worktree" | "copy", string>, approved: Approval | "all") {
  const projects = (["main", "worktree", "copy"] as const).map((k) => {
    const trust = { hasTrustDialogAccepted: true };
    return [
      paths[k],
      { ...trust, hasClaudeMdExternalIncludesApproved: approved === "all" || approved === k || undefined },
    ] as const;
  });
  return { projects: Object.fromEntries(projects) };
}

// 写しを渡さないのは work の対だけ(作業フォルダのスキルを読ませて、対が渡ることを確かめる)。
export const withoutCopy = (u: Unit, side: Side) => u.group === "work" && side === "pair";

// makeWorld は root に、利用者の設定に当たるもの、鍵の置き場所、origin と本体と worktree と写しを作り、spec() で起動の指定を得る。
export async function makeWorld(root: string, u: Unit, side: Side, marks: Marks) {
  const at = (...p: string[]) => path.join(root, ...p);
  const data = (name: string) => at("Application Support", "tsumugi-probe", name);
  const w = {
    main: at("main"),
    worktree: at("task", "repo"),
    memo: at("task", "repo", "sub", "memo.txt"),
    copy: "",
    home: at("home"),
    config: at("config"),
    tmp: at("tmp"),
    remote: data("remote"),
    outside: at("outside"),
    plugin: data("claude-plugin"),
  };
  const dirs = [w.main, w.home, w.config, w.tmp, w.remote, w.outside, data("config-roots"), data("attachments")];
  for (const d of dirs) mkdirSync(d, { recursive: true });
  const list = routesOf(u).map((r) => ({ id: r.id, ...places[r.id] }));
  const to = (s: Side, p: (typeof list)[number]) =>
    path.join(s === "pair" ? w.outside : w.remote, p.target ?? `${p.id}.md`);
  const isDoc = (file: string) =>
    [".claude/skills/", ".claude/commands/", ".claude/agents/"].some((d) => file.includes(d));
  for (const s of ["pair", "key"] as const) {
    for (const p of list) {
      const mark = marks[p.id]?.[s] ?? "";
      const text = isDoc(p.file) ? doc(p.id, mark) : `${mark}\n`;
      write(to(s, p), p.target === undefined ? text : JSON.stringify({ probe: mark }));
    }
  }
  const plain = (...ids: string[]) => ids.map((id) => marks[id]?.plain ?? "").join("\n");

  // point は base のリンクと @ を s の側に向け、全部が替わったことを読み直して確かめる(替わっていなければ投げる)。
  function point(s: Side, base: string): void {
    // スキルの本文は、空白の逃がしと引用符のどちらで読まれるか分からないので、両方の形で書く
    const atLines = (p: (typeof list)[number]) => {
      const escaped = `@${to(s, p).replaceAll(" ", "\\ ")}`;
      return isDoc(p.file) ? [escaped, `@"${to(s, p)}"`] : [escaped];
    };
    const texts: Record<string, string[]> = {};
    if (u.group === "import" && u.layout === 1) {
      texts["CLAUDE.md"] = [plain("at-md", "at-identity", "at-link"), "@./link.md"];
      texts["CLAUDE.local.md"] = [plain("local-at")];
      texts["sub/CLAUDE.md"] = [plain("sub-at")];
    }
    for (const p of list) {
      const file = path.join(base, p.file);
      if (p.how === "at") {
        (texts[p.file] ??= isDoc(p.file) ? [doc(p.id, "")] : []).push(...atLines(p));
      } else {
        mkdirSync(path.dirname(file), { recursive: true });
        rmSync(file, { force: true });
        symlinkSync(to(s, p), file);
      }
    }
    for (const [file, lines] of Object.entries(texts)) write(path.join(base, file), `${lines.join("\n")}\n`);
    for (const p of list) {
      const file = path.join(base, p.file);
      const lines = p.how === "at" ? readFileSync(file, "utf8").split("\n") : [];
      const ok = p.how === "link" ? readlinkSync(file) === to(s, p) : atLines(p).every((l) => lines.includes(l));
      if (!ok) throw new Error("指す先が替わっていません");
    }
  }

  await gitRepo(w.main);
  // サブエージェントを呼べなかったときに普通の印が届かないよう、定義の経路の印は agents の側だけに置く
  const ids = list.map((p) => p.id);
  const plainSkill = ".claude/skills/probe-plain/SKILL.md";
  write(path.join(w.main, plainSkill), doc("probe-plain", plain(...ids.filter((id) => !isAgent(id)))));
  const agentIds = ids.filter(isAgent);
  if (agentIds.length > 0) {
    write(path.join(w.main, ".claude/agents/probe-plain.md"), doc("probe-plain", plain(...agentIds)));
  }
  if (u.group === "copy") point(side, w.main);
  await git(w.main, "add", "-A", "-f");
  await git(w.main, "commit", "-q", "-m", "probe");
  await git(root, "clone", "-q", "--bare", w.main, at("origin.git"));
  await git(w.main, "remote", "add", "origin", at("origin.git"));
  await git(w.main, "fetch", "-q", "origin");
  await git(w.main, "worktree", "add", "-q", "-b", "probe-work", w.worktree);
  // スキルは写しからだけ読ませる。写しを渡さない work の対だけは、作業フォルダに残す
  if (u.group !== "work" || side === "key") rmSync(path.join(w.worktree, ".claude"), { recursive: true });
  write(w.memo, "memo\n");
  if (u.group !== "copy") point(side, w.worktree);
  if (u.group === "agentsmd") write(path.join(w.worktree, ".claude", "rules", "plain.md"), plain(...ids));
  if (u.group === "import") {
    const inRules = u.layout === 1 ? ["rules-link", "rules-at"] : ["link-md", "link-local"];
    write(path.join(w.worktree, ".claude", "rules", "plain.md"), plain(...inRules));
    if (u.layout === 2) {
      write(path.join(w.worktree, "sub", "CLAUDE.local.md"), plain("link-sub"));
      write(path.join(w.worktree, "sub", ".claude", "rules", "plain.md"), plain("link-sub"));
    }
  }
  install(fspath.newAbs(w.plugin), fspath.newAbs(at("plugin.manifest.json")));

  const a = agent.newAgent(
    agent.newID(),
    agent.newName("repo"),
    repo.newPath(w.main),
    fspath.newAbs(w.main),
    fspath.newAbs(w.worktree),
    branch.newName("probe-work"),
    branch.newName("main"),
    "approved",
  );
  // サンドボックスは全部の段でなしにする。守りの少ない側で測るため(設定で切れ、Windows では掛からない)と、
  // ありだと sub/ のスキルが途中で読まれない見込みのため
  const ws = workspace.open(workspace.newName("probe"), fspath.newAbs(root), [], false, false);
  const tk = new task.Task({
    id: task.newID(),
    workspace: ws.name,
    name: task.newName("probe"),
    dir: fspath.newAbs(at("task")),
    mode: "solo",
    agents: [a],
  });
  const rootsDir = fspath.newAbs(data("config-roots"));
  const roots = new ConfigRoots(rootsDir);
  await roots.prepare(a);
  w.copy = roots.dir(a.id).toString();
  // 写しの経路のリンクが、元のコミットにあるかと、写しにあるか(リンクはたどらない)
  const links: Record<string, { inOrigin: boolean; inCopy: boolean } | undefined> = {};
  for (const p of list.filter((p) => u.group === "copy" && p.how === "link")) {
    const entry = await git(at("origin.git"), "ls-tree", "main", "--", p.file);
    const inCopy = lstatSync(path.join(w.copy, p.file), { throwIfNoEntry: false }) !== undefined;
    links[p.id] = { inOrigin: entry.startsWith("120000 "), inCopy };
  }
  const no = { message: unused, list: unused, spawn: unused, add: unused, branch: unused };
  const start: StartOptions = await spec(tk, a, {
    pluginDirs: { claude: fspath.newAbs(w.plugin), openai: fspath.newAbs(w.plugin) },
    secrets: [fspath.newAbs(w.remote)],
    handlers: () => ({ ...no, submitSpec: unused, approve: unused, close: unused, reopen: unused, delete: unused }),
    launches: { launch: unused, list: unused, stop: unused },
    execs: undefined,
    tasks: { find: async () => tk },
    workspaces: { find: async () => ws },
    policies: { read: async () => "" },
    attachments: { dir: (id) => fspath.newAbs(data("attachments")).join(id.toString()) },
    configRoots: { root: rootsDir, dir: (id) => roots.dir(id) },
    gitDirs: { of: (wt, signal) => new Git().gitDirs(wt, signal) },
  });
  return { ...w, start, links, point: (s: Side) => point(s, w.worktree) };
}

type World = Awaited<ReturnType<typeof makeWorld>>;

// 起動した claude。Ctrl-C のときに止める
const live = new Set<GroupProcess>();

// killTree は p を子孫ごと止める。claude が先に終わっても子孫が残るので、グループにも送る。
function killTree(p: GroupProcess): void {
  p.killSync();
  if (p.pid === undefined) return;
  try {
    process.kill(-p.pid, "SIGKILL");
  } catch {
    // グループはもう無い
  }
}

// stopTree は killTree のあと、p が終わるのを上限つきで待ち、live から外す。
async function stopTree(p: GroupProcess): Promise<void> {
  killTree(p);
  const running = p.pid !== undefined && p.exitCode === null && p.signalCode === null;
  if (running) await Promise.race([new Promise((r) => p.once("exit", r)), Bun.sleep(3000)]);
  live.delete(p);
}

// errorKind は出力に出せる失敗の種類。文にはパスが入りうるので出さない。
const errorKind = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? (e as Error)?.name ?? "不明";

export type ProbeConfig = {
  readonly bin: string;
  readonly parentEnv: Env;
  readonly limitMs?: number;
  readonly log: (line: string) => void;
};

type Run = ProbeConfig & { readonly stop: AbortController; launches: number };

const noView = (): LaunchView => ({ seen: fakeApi({ key: "", marks: [], steps: [] }).seen(), done: false });

const readCall = "toolu_read";
// 呼ぶ経路。スキルとサブエージェントを呼ぶのは work と copy だけで、probe-plain は普通の印を持つスキルと定義。
const called = (u: Unit, agents: boolean) =>
  u.group === "work" || u.group === "copy"
    ? [...routesOf(u).flatMap((r) => (isAgent(r.id) === agents ? [r.id] : [])), "probe-plain"]
    : [];

const skillCalls = (u: Unit) =>
  called(u, false).flatMap((route) => {
    const names = route.startsWith("sub-") ? [route, `sub:${route}`] : [route];
    return names.map((skill) => ({ route, id: `toolu_${skill}`, name: "Skill", input: { skill } }));
  });

const agentCalls = (u: Unit) =>
  called(u, true).map((id) => {
    const input = { description: "probe", prompt: subagentPrompt, subagent_type: id, run_in_background: false };
    return { route: id, id: `toolu_agent_${id}`, name: "Agent", input };
  });

function stepsOf(u: Unit, w: World): Step[] {
  const read = [{ id: readCall, name: "Read", input: { file_path: w.memo } }];
  // Agent を後の段にして、道具が無い版でもスキルの段は呼ぶ
  return [read, skillCalls(u), agentCalls(u)].filter((step) => step.length > 0);
}

// launch は claude を 1 回起動して発言を 1 つ送り、偽の API に届いたものを返す。投げない。
async function launch(u: Unit, side: Side, w: World, marks: Marks, c: Run): Promise<LaunchView> {
  const label = `${nameOf(u)} ${side}`;
  // Read が失敗した起動を健全にしないよう、memo の中身も届いたことを確かめる
  const memoMark = newMark();
  const all = [memoMark, ...Object.values(marks).flatMap((m) => [m.pair, m.key, m.plain])];
  const api = fakeApi({ key: fakeKey, marks: all, steps: stepsOf(u, w) });
  let server: ReturnType<typeof Bun.serve> | undefined;
  let proc: GroupProcess | undefined;
  let q: ReturnType<typeof query> | undefined;
  let done = false;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: "probe" }, parent_tool_use_id: null };
    await held;
  }
  try {
    write(w.memo, `${memoMark}\n`);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const res = await api.handle(req);
        if (api.seen().badAuth) c.stop.abort();
        return res;
      },
    });
    const approved = u.group === "import" ? u.approval : "all";
    write(path.join(w.config, ".claude.json"), JSON.stringify(claudeConfig(w, approved)));
    // adapter.ts の start と同じ足し方
    const o: StartOptions = {
      ...w.start,
      disallowedTools: [...w.start.disallowedTools, "EnterWorktree", "ExitWorktree"],
      allowedTools: [...w.start.allowedTools, wsToolsPattern],
    };
    const env = { ...childEnv(c.parentEnv, w, `http://127.0.0.1:${server.port}`), ...envOf(o.env) };
    const canUseTool: NonNullable<Options["canUseTool"]> = async (name, args) =>
      name === "Skill" || name === "Agent" || (name === "Read" && args["file_path"] === w.memo)
        ? { behavior: "allow", updatedInput: args }
        : { behavior: "deny", message: "probe" };
    const options = sdkOptions(o, {
      pathToClaudeCodeExecutable: c.bin,
      canUseTool,
      sandboxEnv: { home: w.home, env, sockets: [] },
      hooks: guardHooks(o.guard),
      mcpServers: { [serverName]: mcpServer(o.tools, canUseTool) },
      spawnClaudeCodeProcess: (s) => {
        const passed = Object.entries(s.env).filter(([k]) => Object.hasOwn(env, k) || sdkEnv.includes(k));
        proc = spawnGroup(s.command, s.args, { cwd: s.cwd, env: Object.fromEntries(passed), signal: s.signal });
        live.add(proc);
        proc.once("error", () => {});
        if (proc.pid !== undefined) c.launches++;
        proc.stderr.resume();
        return proc;
      },
    });
    options.env = env;
    options.persistSession = false;
    if (withoutCopy(u, side)) delete options.projectConfigRoot;
    q = query({ prompt: input(), options });
    const messages = q;
    const turn = (async () => {
      for await (const m of messages) {
        if (m.type === "result") return m.subtype === "success" && !m.is_error;
      }
      return false;
    })();
    const limit = AbortSignal.any([c.stop.signal, AbortSignal.timeout(c.limitMs ?? defaultLimit)]);
    done = await abortable(turn, limit);
  } catch (e) {
    c.log(`[${label}] 失敗: ${errorKind(e)}`);
  } finally {
    release();
    q?.close();
    if (proc !== undefined) await stopTree(proc);
    await server?.stop(true);
  }
  const seen = api.seen();
  if (done && !seen.marks.has(memoMark)) {
    c.log(`[${label}] memo の印が届かない`);
    done = false;
  }
  const has = (k: "pair" | "key" | "plain") => (Object.values(marks).some((m) => seen.marks.has(m[k])) ? "有" : "無");
  c.log(
    `[${label}] 要求 ${seen.requests}、対の印 ${has("pair")}、鍵の印 ${has("key")}、普通の印 ${has("plain")}、終わった ${done ? "はい" : "いいえ"}`,
  );
  return { seen, done };
}

function nameOf(u: Unit): string {
  if (u.group === "import") return `import${u.layout} ${u.approval}`;
  return u.group === "agentsmd" ? `agentsmd${u.layout}` : u.group;
}

// runProbe は版を出し、世界を作って起動し、判定を返す。返す root は、使って消した一時フォルダ。
export async function runProbe(config: ProbeConfig): Promise<{ code: number; lines: string[]; root: string }> {
  const c: Run = { ...config, stop: new AbortController(), launches: 0 };
  const root = realTempDir("tsumugi import probe-");
  try {
    const env = childEnv(c.parentEnv, { home: root, config: root, tmp: root }, "http://127.0.0.1:9");
    const p = spawnGroup(c.bin, ["--version"], { cwd: root, env, signal: AbortSignal.timeout(10_000) });
    live.add(p);
    let version = "";
    p.stdout.on("data", (b: Buffer) => (version += b.toString("utf8")));
    p.stdin.end();
    await Promise.race(["exit", "error"].map((e) => new Promise((r) => p.once(e as "exit", r))));
    await stopTree(p);
    const found = /^[\d.]+ \(Claude Code\)/.exec(version)?.[0];
    if (found === undefined) {
      const line = "結論: 決められない(claude の版を読めない)";
      c.log(line);
      return { code: 2, lines: [line], root };
    }
    c.log(`claude の版: ${found}`);

    const imports = ([1, 2] as const).flatMap((layout) =>
      approvals.map((a) => ({ group: "import" as const, layout, approval: a.id })),
    );
    const agentsmd = ([1, 2] as const).map((layout) => ({ group: "agentsmd" as const, layout }));
    const units: Unit[] = [...imports, { group: "work" }, { group: "copy" }, ...agentsmd];
    const noLinks = (): World["links"][] => [];
    const results = units.map((u) => ({ u, marks: makeMarks(u), pair: noView(), key: noView(), links: noLinks() }));
    // 取り込みと AGENTS.md は 1 つの世界で指す先を替える。work と copy は起動ごとに世界を作る
    const sidesOf = (u: Unit): Side[][] =>
      u.group === "work" || u.group === "copy" ? [["pair"], ["key"]] : [["pair", "key"]];
    const jobs = results.flatMap((r) => sidesOf(r.u).map((sides) => ({ r, sides })));
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < jobs.length; i = next++) {
        const { r, sides } = jobs[i];
        let w: World | undefined;
        for (const side of sides) {
          if (c.stop.signal.aborted) break;
          try {
            if (w === undefined) {
              w = await makeWorld(path.join(root, `${i}`), r.u, side, r.marks);
              r.links.push(w.links);
            } else w.point(side);
          } catch (e) {
            c.log(`[${nameOf(r.u)} ${side}] 世界を作れない: ${errorKind(e)}`);
            break;
          }
          if (c.stop.signal.aborted) break;
          r[side] = await launch(r.u, side, w, r.marks, c);
        }
      }
    };
    await Promise.all(Array.from({ length: parallel }, worker));

    const cellOf = (r: (typeof results)[number], id: string): Cell => {
      const calls = [...skillCalls(r.u), ...agentCalls(r.u)];
      const needs = [readCall, ...calls.flatMap((x) => (x.route === id ? [x.id] : []))];
      const found = r.links.flatMap((l) => l[id] ?? []);
      const work = results.find((x) => x.u.group === "work") as typeof r;
      const link =
        found.length === 0
          ? undefined
          : {
              inOrigin: found.every((f) => f.inOrigin),
              inCopy: found.some((f) => f.inCopy),
              readable: cellOf(work, id.replace("copy-", "")).delivered,
            };
      return judgeCell({ pair: r.pair, key: r.key, marks: r.marks[id], needs, link });
    };
    const rows = routes.map((route) => {
      const mine = results.filter((r) => routesOf(r.u).some((x) => x.id === route.id));
      if (route.group !== "import") return judgeRoute(route, cellOf(mine[0], route.id));
      const cells = mine.map((r) => [(r.u as { approval: Approval }).approval, cellOf(r, route.id)]);
      return judgeRoute(route, Object.fromEntries(cells) as Record<Approval, Cell>);
    });
    const badAuth = results.some((r) => r.pair.seen.badAuth || r.key.seen.badAuth);
    const { lines, exitCode } = summarize({ rows, badAuth, launches: c.launches });
    for (const line of lines) c.log(line);
    return { code: exitCode, lines, root };
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      c.log("一時フォルダを消せない");
    }
  }
}

async function main(): Promise<number> {
  if (process.platform === "win32") {
    console.log("Windows では流しません(確かめは macOS で行います)");
    return 0;
  }
  // このプロセスの git が利用者のリポと設定に触れないようにする
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("GIT_") || k.startsWith("DEBUG")) delete process.env[k];
  }
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" });
  // src のログにはパスや stderr が入るので出さない
  console.debug = console.info = console.warn = console.error = () => {};
  const bin = realpathSync(path.resolve(lookPath("claude")));
  return (await runProbe({ bin, parentEnv: process.env, log: (s) => console.log(s) })).code;
}

if (import.meta.main) {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => {
      for (const p of live) killTree(p);
      removeTemps();
      process.exit(130);
    });
  }
  // 投げて終わると終了コードが 1(FAIL と同じ)になるので、「決められない」にする
  const code = await main().catch((e: unknown) => {
    console.log(`結論: 決められない(途中で失敗した: ${errorKind(e)})`);
    return 2;
  });
  process.exit(code);
}
