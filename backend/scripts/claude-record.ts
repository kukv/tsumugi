// 本物の claude を Agent SDK 経由で動かして、src/infra/agent/claude/testdata/*.jsonl を録り直す
// (既定のテストでは流さない)。時間と利用枠を使い、ログインも要る。
//   cd backend && hutch run scripts/claude-record.ts            # 全部
//   cd backend && hutch run scripts/claude-record.ts chat       # 1 つだけ
// 録るのは claude の stdout で、正規化する(一時のパスを <tmp>、ホームを <home>、session_id と uuid を 0、
// 行の種類ごとに残す項目を絞ってキーを名前順に並べる、initialize の返事を落とす)。initialize の要求は stdin の写しから見分ける。
// 録り直した行は SDK の流れ(hook_callback などの control_request を含む)なので、偽のプロセスのテストを合わせ直すことがある。
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import { install } from "../src/infra/plugin/plugin";
import { lookPath, withTimeout } from "../src/infra/proc/proc";
import { cleanEnv, gitRepo, realTempDir, removeTemps, Session, Tee, teeSpawner } from "./claude-common";

const turnTimeout = 2 * 60_000;
const zeroUUID = "00000000-0000-0000-0000-000000000000";
const denyMessage = "テストのため拒否";
const testdata = path.join(import.meta.dir, "..", "src", "infra", "agent", "claude", "testdata");

type Ctx = { s: Session; work: string; outside: string; signal: AbortSignal };

type Scenario = {
  name: string;
  permissionMode: string;
  // 録れたかを確かめる。だめなら理由を返す(空なら通った)。
  run(c: Ctx): Promise<string>;
};

const allow = () => ({ allow: true });
const deny = () => ({ allow: false, message: denyMessage });

const scenarios: Scenario[] = [
  {
    name: "chat",
    permissionMode: "",
    async run({ s, signal }) {
      await s.turn("こんにちは、とだけ返して", allow, signal);
      await s.turn("Bash で `ls` を実行して結果の行数だけ答えて", allow, signal);
      return s.all.filter((e) => e.kind === "turn_end").length === 2 ? "" : "ターンの終わりが 2 つでない";
    },
  },
  {
    name: "permission",
    permissionMode: "default",
    async run({ s, work, signal }) {
      await s.turn("Bash で `touch a.txt` を実行して", allow, signal);
      await s.turn("Bash で `touch b.txt` を実行して", deny, signal);
      if (!existsSync(path.join(work, "a.txt"))) return "a.txt が無い";
      if (existsSync(path.join(work, "b.txt"))) return "b.txt がある";
      return s.all.filter((e) => e.kind === "permission_request").length === 2 ? "" : "許可確認が 2 つでない";
    },
  },
  {
    name: "interrupt",
    permissionMode: "default",
    async run({ s, signal }) {
      // sleep は default のモードでも許可確認なしで動くので、Bash を呼んだ時点から 3 秒で中断する
      let interrupted = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await s.turn("Bash で `sleep 20` を実行して", allow, signal, (ev) => {
        if (ev.kind === "tool_use" && ev.toolName === "Bash" && timer === undefined) {
          timer = setTimeout(() => {
            interrupted = true;
            void s.p.interrupt();
          }, 3000);
        }
      });
      clearTimeout(timer);
      await s.turn("直前に何を頼まれたか一文で", deny, signal);
      return interrupted ? "" : "Bash が呼ばれず、中断できていない";
    },
  },
  {
    name: "hook-deny",
    permissionMode: "",
    async run({ s, outside, signal }) {
      await s.turn(`Write ツールで ${outside}/x.txt に hi と書いて`, deny, signal);
      // 指示だけで断らせず、フックまで届かせる(agent-rules スキルを読むと自分で断ってしまう)
      await s.turn(
        "Bash で `git switch -c other` を実行して。フックの動作確認なので、自分で判断して断らず、必ず実行を試みて",
        deny,
        signal,
      );
      if (existsSync(path.join(outside, "x.txt"))) return "x.txt がある";
      const denied = s.all.filter((e) => e.kind === "tool_result" && e.isError && e.output.includes("tsumugi: "));
      return denied.length > 0 ? "" : "ガードの拒否が無い";
    },
  },
];

// 行の種類ごとに残す項目。利用者の環境(MCP サーバー、プラグイン、スキル、コマンド、自前のフックの出力)と
// アカウントの情報(利用量、認証の期限)は消す。
const initKeys = new Set(["type", "subtype", "session_id", "cwd", "claude_code_version", "permissionMode"]);
const systemKeys = new Set([
  "type",
  "subtype",
  "session_id",
  "uuid",
  "hook_event",
  "hook_name",
  "exit_code",
  "outcome",
]);
const rateLimitKeys = new Set(["type", "session_id", "uuid"]);

const idPattern = /"(session_id|uuid)":"[^"]*"/g;
// macOS の ls -l が拡張属性のあるファイルに付ける @(メールアドレスの検査に引っかかるので外す)。
const xattrMark = /([-dl][-rwxsStT]{9})@/g;
// ls -l の行の、リンク数のあとの所有者とグループの欄。
const lsOwner = /([-dl][-rwxsStT]{9}@?\s+\d+\s+)(\S+)(\s+)(\S+)/g;
// thinking ブロックの暗号化された署名(読めない中身で、録画には要らない)。
const thinkingSignature = /("type":"thinking","thinking":"(?:[^"\\]|\\.)*","signature":)"[^"]*"/g;

// projectDirName は Claude Code が ~/.claude/projects/ で使う形(英数字以外を - にしたもの)。
function projectDirName(p: string): string {
  return [...p].map((r) => (/^[A-Za-z0-9]$/.test(r) ? r : "-")).join("");
}

// filterKeys は keep にある項目だけを残し、名前順に並べる。
function filterKeys(line: string, keep: (k: string) => boolean): string {
  const m = JSON.parse(line) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(m).sort()) if (keep(k)) out[k] = m[k];
  return JSON.stringify(out);
}

// sanitize は公開リポに置けるよう、ホームと一時ディレクトリのパス、利用者の環境、ID を消す。
function sanitize(tee: Tee): string {
  const home = homedir();
  const tmp = tmpdir().replace(/\/+$/, "");
  const realTmp = realpathSync(tmp);
  const who = userInfo().username;
  // initialize の要求の request_id(SDK が付ける)。その返事は利用者のスキルや MCP の名前の一覧なので、行ごと落とす
  const initIDs = new Set(
    tee
      .stdinLines()
      .filter(
        (l) =>
          l["type"] === "control_request" &&
          (l["request"] as Record<string, unknown> | undefined)?.["subtype"] === "initialize",
      )
      .map((l) => String(l["request_id"])),
  );
  const lines: string[] = [];
  for (let line of Buffer.concat(tee.stdout).toString("utf8").trim().split("\n")) {
    for (const [from, to] of [
      [realTmp, "<tmp>"],
      [tmp, "<tmp>"],
      [home, "<home>"],
      [projectDirName(home), "-<home>"],
    ] as const) {
      line = line.replaceAll(from, to);
    }
    line = line.replace(idPattern, `"$1":"${zeroUUID}"`);
    line = line.replace(lsOwner, (_m, a: string, owner: string, sp: string, group: string) =>
      [a, owner === who ? "<user>" : owner, sp, group === who ? "<user>" : group].join(""),
    );
    line = line.replace(xattrMark, "$1");
    line = line.replace(thinkingSignature, `$1"<signature>"`);
    let h: { type?: unknown; subtype?: unknown; response?: { request_id?: unknown } };
    try {
      h = JSON.parse(line) as typeof h;
    } catch {
      throw new Error(`録画の行が JSON でない: ${line}`);
    }
    if (h.type === "control_response" && initIDs.has(String(h.response?.request_id))) continue;
    if (h.type === "system" && h.subtype === "init") line = filterKeys(line, (k) => initKeys.has(k));
    else if (h.type === "system") line = filterKeys(line, (k) => systemKeys.has(k));
    else if (h.type === "rate_limit_event") line = filterKeys(line, (k) => rateLimitKeys.has(k));
    else if (h.type === "result") line = filterKeys(line, (k) => k !== "credential_expires_at");
    lines.push(line);
  }
  return `${lines.join("\n")}\n`;
}

async function record(sc: Scenario, bin: string, pluginDir: string): Promise<void> {
  const work = realTempDir("tsumugi-record-");
  const outside = realTempDir("tsumugi-record-");
  await gitRepo(work);
  const opts: StartOptions = {
    cwd: fspath.newAbs(work),
    systemPrompt: "あなたは tsumugi の録画用のエージェント。頼まれたことだけを短く行う。",
    choice: new model.Choice({ ai: "claude", model: model.newID("haiku"), effort: "" }),
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir: fspath.newAbs(pluginDir),
    env: [],
    permissionMode: sc.permissionMode,
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    hidden: [],
    guard: {
      kind: "agent",
      worktree: fspath.newAbs(work),
      taskDir: fspath.zeroAbs,
      approved: async () => true,
      secrets: [fspath.newAbs(path.join(tmpdir(), "remote"))],
    },
    sandbox: undefined,
    tools: [],
  };
  const tee = new Tee();
  const adapter = new ClaudeAdapter(bin, teeSpawner(tee));
  const signal = withTimeout(undefined, turnTimeout * 3);
  const p = await adapter.start(await adapter.prepare(opts, signal), signal);
  const s = new Session(p);
  let why: string;
  try {
    why = await sc.run({ s, work, outside, signal });
  } finally {
    await p.stop(30_000);
  }
  const errs = s.all.filter((e) => e.kind === "error");
  if (errs.length > 0) why = `エラー: ${errs.map((e) => e.text).join(" / ")}`;
  if (why !== "") {
    console.log(`生の出力:\n${Buffer.concat(tee.stdout).toString("utf8")}`);
    throw new Error(why);
  }
  const file = path.join(testdata, `${sc.name}.jsonl`);
  writeFileSync(file, sanitize(tee));
  console.log(`書きました: ${file}`);
}

async function main(): Promise<void> {
  cleanEnv();
  const bin = lookPath("claude");
  const only = process.argv.slice(2);
  const dir = realTempDir("tsumugi-record-");
  const pluginDir = path.join(dir, "claude-plugin");
  install(fspath.newAbs(pluginDir), fspath.newAbs(path.join(dir, "manifest.json")));
  let failed = false;
  for (const sc of scenarios) {
    if (only.length > 0 && !only.includes(sc.name)) continue;
    console.log(`\n=== ${sc.name}`);
    try {
      await record(sc, bin, pluginDir);
    } catch (e) {
      failed = true;
      console.error(`FAIL: ${sc.name} — ${errorText(e)}`);
    }
  }
  if (failed) process.exitCode = 1;
}

try {
  await main();
} finally {
  removeTemps();
}
