// 一時的な確かめ(マージの前に外す): 道具のキャッシュを専用の場所に分ける環境変数が、どこに届くかを、本物の claude と偽の API で見る。
// 使い方: bun scripts/tool-cache-check.ts(HOME は空のフォルダ、PATH に claude)
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import { defaultToolCache, envScript } from "../src/infra/agent/claude/toolcache";
import { Git } from "../src/infra/git/git";
import { install } from "../src/infra/plugin/plugin";
import { cleanEnv, git, gitRepo, Session, Tee, teeSpawner } from "./claude-common";

cleanEnv();

// モデルの代わり。「CALL <JSON>」で頼まれた道具を 1 回だけ呼ぶ
type Block = { type: string; text?: string };
type Body = { model: string; tools?: { name: string }[]; messages: { role: string; content: string | Block[] }[] };
const api = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/v1/messages/count_tokens") return Response.json({ input_tokens: 1 });
    if (pathname !== "/v1/messages") return Response.json({}, { status: 404 });
    const body = (await req.json()) as Body;
    const content = body.messages.findLast((m) => m.role === "user")?.content ?? "";
    const last: Block[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
    const call = /CALL (\{.*\})/.exec(last.map((b) => b.text ?? "").join("\n"))?.[1];
    let block: { type: string; name?: string; input?: object; text?: string } = { type: "text", text: "ok" };
    if (call !== undefined && !last.some((b) => b.type === "tool_result")) {
      const want = JSON.parse(call) as { name: string; input: object };
      if (body.tools?.some((t) => t.name === want.name) === true) {
        block = { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, ...want } as typeof block;
      } else {
        block = { type: "text", text: `道具がありません: ${want.name}` };
      }
    }
    const usage = { input_tokens: 1, output_tokens: 1 };
    const tool = block.type === "tool_use";
    const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: body.model };
    const events = [
      { type: "message_start", message: { ...message, content: [], usage, stop_reason: null, stop_sequence: null } },
      {
        type: "content_block_start",
        index: 0,
        content_block: tool ? { ...block, input: {} } : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: tool
          ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
          : { type: "text_delta", text: block.text ?? "" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage },
      { type: "message_stop" },
    ];
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  },
});
process.env["ANTHROPIC_BASE_URL"] = `http://127.0.0.1:${api.port}`;
process.env["ANTHROPIC_API_KEY"] = "dummy";
process.env["npm_config_cache"] = "/user-cache";
// アプリが受け継いでいても、外で動くものに渡らないこと
process.env["SANDBOX_RUNTIME"] = "1";

const base = path.join(realpathSync(homedir()), "check");
const at = (...p: string[]) => path.join(base, ...p);
const wt = at("task", "agent");
mkdirSync(at("repo"), { recursive: true });
mkdirSync(at("task"), { recursive: true });
mkdirSync(at("bin"), { recursive: true });
await gitRepo(at("repo"));
await git(at("repo"), "worktree", "add", "-q", "-b", "agent", wt);
install(fspath.newAbs(at("plugin")), fspath.newAbs(at("plugin.manifest.json")));

// 見つけた値を worktree に書く。outside は、サンドボックスの外でだけ書ける場所
const probe = at("bin", "cache-probe");
writeFileSync(
  probe,
  `#!/bin/sh
out="${wt}/seen-$1"
{ echo "cache=\${npm_config_cache-なし}"; echo "sandbox=\${SANDBOX_RUNTIME-なし}"; echo "envfile=\${CLAUDE_ENV_FILE-なし}"; } >"$out"
if (echo x >"${at("outside")}-$1") 2>/dev/null; then echo "場所=外" >>"$out"; else echo "場所=中" >>"$out"; fi
`,
);
const outer = at("bin", "outer-probe");
writeFileSync(outer, `#!/bin/sh\nexec "${probe}" "$@"\n`);
for (const f of [probe, outer]) chmodSync(f, 0o755);
process.env["PATH"] = `${at("bin")}:${process.env["PATH"] ?? ""}`;

const { dir, envFile } = defaultToolCache();
const agentCache = path.join(dir, "npm");
const envBody = envScript(dir, "");
// 利用者のキャッシュ。中からは書けないこと
const home = realpathSync(homedir());
const mac = process.platform === "darwin";
const users = [
  ".npm",
  ".bun/install/cache",
  ".yarn/berry",
  ...(mac
    ? ["Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/Yarn", "Library/Caches/mise"]
    : [".local/share/pnpm/store", ".cache/pnpm", ".cache/yarn", ".cache/mise"]),
].map((p) => path.join(home, p));
for (const d of users) mkdirSync(d, { recursive: true });
const tools = at("bin", "tools-probe");
writeFileSync(
  tools,
  `#!/bin/sh
cd "${wt}" || exit 1
: >seen-tools
say() { echo "$1" >>seen-tools; }
try() { name="$1"; shift; if "$@" >"log-$name" 2>&1; then say "OK $name"; else say "NG $name: $(tail -n 3 "log-$name" | tr '\\n' ' ')"; fi; }
proj() { mkdir -p "$1" && echo '{"name":"p","version":"1.0.0"}' >"$1/package.json"; }
for d in ${users.map((u) => `"${u}"`).join(" ")}; do
  if (echo x >"$d/planted") 2>/dev/null; then say "NG 書けた: $d"; else say "OK 書けない: $d"; fi
done
proj a; proj b; proj c; proj d
try npx npx -y cowsay@1.6.0 hi
try npm sh -c 'cd a && npm i is-number@7.0.0'
try bun sh -c 'cd b && bun add is-number@7.0.0'
try yarn1 sh -c 'cd c && npx -y yarn@1.22.22 add is-number@7.0.0'
try pnpm10 sh -c 'cd d && npx -y pnpm@10.18.0 add is-number@7.0.0'
proj e; proj f; proj g
grep -E 'ERR|Error|EROFS|EPERM|EACCES' log-pnpm10 | head -n 4 | while read -r l; do say "情報 $l"; done
PNPM_HOME="${dir}/pnpm" try pnpm10home sh -c 'cd e && npx -y pnpm@10.18.0 add is-number@7.0.0 && npx -y pnpm@10.18.0 store path'
say "情報 $(tail -n 1 log-pnpm10home)"
PNPM_HOME="${dir}/pnpm" try pnpm11home sh -c 'cd f && npx -y pnpm@11 add is-number@7.0.0 && npx -y pnpm@11 store path'
say "情報 $(tail -n 1 log-pnpm11home)"
try pnpm11 sh -c 'cd g && npx -y pnpm@11 add is-number@7.0.0 && npx -y pnpm@11 store path'
say "情報 $(tail -n 1 log-pnpm11)"
try mise mise ls-remote jq
say "専用: $(ls "${dir}" | tr '\\n' ' ')"
say 最後まで
`,
);
chmodSync(tools, 0o755);

const hook = (name: string) => [{ hooks: [{ type: "command", command: `"${probe}" ${name}` }] }];
const claudeDir = path.join(homedir(), ".claude");
mkdirSync(path.join(claudeDir, "commands"), { recursive: true });
writeFileSync(
  path.join(claudeDir, "settings.json"),
  JSON.stringify({
    hooks: { SessionStart: hook("hook-start"), PreToolUse: hook("hook-pre"), Stop: hook("hook-stop") },
    sandbox: { excludedCommands: ["outer-probe *"] },
  }),
);
writeFileSync(path.join(claudeDir, "commands", "inline.md"), "結果: !`cache-probe inline`\n");
writeFileSync(
  path.join(homedir(), ".claude.json"),
  JSON.stringify({
    hasCompletedOnboarding: true,
    mcpServers: { probe: { type: "stdio", command: probe, args: ["mcp"] } },
  }),
);

const agent = fspath.newAbs(wt);
const opts: StartOptions = {
  cwd: agent,
  systemPrompt: "動作確認",
  choice: new model.Choice({ model: model.newID("haiku"), effort: "" }),
  resume: undefined,
  resumeAt: "",
  pluginDir: fspath.newAbs(at("plugin")),
  env: [],
  permissionMode: "",
  allowedTools: [],
  disallowedTools: [],
  readable: [],
  tools: [],
  guard: { kind: "agent", worktree: agent, taskDir: fspath.newAbs(at("task")), approved: async () => true },
  sandbox: sandbox.forAgent(agent, await new Git().gitDirs(agent)),
};
const adapter = new ClaudeAdapter("claude", teeSpawner(new Tee()), undefined, () => []);
const proc = await adapter.start(await adapter.prepare(opts));
const s = new Session(proc);
const ask = async (text: string) => {
  try {
    await s.turn(text, () => ({ allow: true }), AbortSignal.timeout(130_000));
  } catch (e) {
    console.log(`    終わりません: ${String(e)}`);
  }
};
const call = (name: string, input: object) => ask(`CALL ${JSON.stringify({ name, input })}`);
await call("Bash", { command: "cache-probe bash", description: "check" });
await call("Bash", { command: "outer-probe excluded", description: "check" });
await call("Bash", { command: "cache-probe background", description: "check", run_in_background: true });
await call("Bash", { command: "tools-probe", description: "check", timeout: 120_000 });
await call("Monitor", { command: "cache-probe monitor", description: "check", timeout_ms: 10_000 });
await Bun.sleep(3000);
await ask("/inline");
await proc.stop(5000);
await api.stop(true);

type Seen = { cache: string; sandbox: string; envfile: string; 場所: string };
const seen = (name: string): Seen | undefined => {
  const file = path.join(wt, `seen-${name}`);
  if (!existsSync(file)) return undefined;
  const lines = readFileSync(file, "utf8").trim().split("\n");
  return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) as Seen;
};
let ok = true;
const want: [string, string, string][] = [
  ["bash", agentCache, "中"],
  ["background", agentCache, "中"],
  ["excluded", "/user-cache", "外"],
  ["mcp", "/user-cache", "外"],
  ["hook-start", "/user-cache", "外"],
  ["hook-pre", "/user-cache", "外"],
  ["hook-stop", "/user-cache", "外"],
];
for (const [name, cache, where] of want) {
  const got = seen(name);
  const good = got?.cache === cache && got.場所 === where;
  if (!good) ok = false;
  console.log(`${good ? "OK" : "NG"}  ${name}: ${JSON.stringify(got ?? "動いていません")}`);
}
for (const name of ["monitor", "inline"]) {
  const got = seen(name);
  // 中で利用者のキャッシュを指すのは、書けずに失敗するだけなのでよい。外で専用のものを指すのだけが困る
  if (got?.場所 === "外" && got.cache !== "/user-cache") ok = false;
  console.log(`情報 ${name}: ${JSON.stringify(got ?? "動いていません")}`);
}
const ran = path.join(wt, "seen-tools");
const lines = existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : ["NG 道具が動いていません"];
for (const line of lines) console.log(line);
if (lines.some((l) => l.startsWith("NG")) || lines.at(-1) !== "最後まで") ok = false;
const kept = readFileSync(envFile, "utf8") === envBody;
if (!kept) ok = false;
console.log(`${kept ? "OK" : "NG"}  環境変数のファイルが書き足されていない`);
process.exit(ok ? 0 : 1);
