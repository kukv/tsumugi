// アプリの守り(src/infra/agent/claude/ のフックとサンドボックス)が、本物の Claude Code に渡しても効くことを確かめる。
//   cd backend && bun scripts/claude-guard-smoke.ts    # CI が macOS と Windows で流す。サンドボックスの中では動かない
// アプリと同じ道(ClaudeAdapter)で起動し、偽の API の返事で道具を順に呼ばせて、何が動いて何が止まったかを見る。
// 落ちるのは、守りの渡し方を間違えたときと、Claude Code の側の受け取り方が変わったとき:
// - 守りのせいで、担当の中のふつうのコマンドや編集まで止まる
// - フックが断ったコマンドや編集が動く(フックが渡っていない)
// - フックが失敗したときに、止まらずに動く(onFailure: "block" が渡っていない)
// - 利用者の設定か、コマンドやパスの書き方しだいで、フックが呼ばれない
// - アプリの道具(createSdkMcpServer)が呼ばれない
// - 強制で止めたあとに、動いていたコマンドが残る(Claude Code のコマンドの起こし方が変わった)
// - macOS: フックでは分からない、担当の外への書き込みや鍵の読み取りが動く(サンドボックスが渡っていない)
// 何を断るかの判断の中身は見ない(それは src の隣のテストが見る)。Windows ではサンドボックスを渡さないので、フックだけを見る。
// 接続先は手元の偽の API だけで、鍵も偽の文字列なので、ログインも利用枠も使わない。ホームと Claude の設定の置き場所は一時フォルダに向ける。
// フォルダの名前には空白と日本語を入れ、どの項目もそのパスで流す。
// 「担当の外」と「鍵」も同じ一時フォルダの中に作るので、守りが効かなくても利用者のファイルは壊れない。
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { StartOptions, ToolSpec } from "../src/app/session/cli";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import type { Spawner } from "../src/infra/agent/claude/process";
import { gitBashEnv } from "../src/infra/agent/gitbash";
import { run, spawnGroup } from "../src/infra/proc/proc";
import { beatCommand, plantBeat } from "./beat";
import { realTempDir, Session } from "./claude-common";
import { decode, fakeApi, toolResults } from "./claude-import-probe-judge";

const onWindows = process.platform === "win32";
const fakeKey = "tsumugi-probe-not-a-real-key";
const limitMs = 180_000;

// 親から受け継ぐ環境変数。ログインや鍵になりうるものを渡さないよう、要るものだけを残す。
const keep = new Set(
  ["PATH", "LANG", "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramData"].map(
    (k) => k.toLowerCase(),
  ),
);

function isolateEnv(dirs: { home: string; config: string; tmp: string }, baseUrl: string): void {
  for (const k of Object.keys(process.env)) if (!keep.has(k.toLowerCase())) delete process.env[k];
  const proxy = "http://127.0.0.1:9";
  Object.assign(process.env, {
    HOME: dirs.home,
    USERPROFILE: dirs.home,
    APPDATA: path.join(dirs.home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(dirs.home, "AppData", "Local"),
    TMPDIR: dirs.tmp,
    TEMP: dirs.tmp,
    TMP: dirs.tmp,
    CLAUDE_CODE_TMPDIR: dirs.tmp,
    CLAUDE_CONFIG_DIR: dirs.config,
    ANTHROPIC_API_KEY: fakeKey,
    ANTHROPIC_BASE_URL: baseUrl,
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: "127.0.0.1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
    GIT_CONFIG_GLOBAL: path.join(dirs.home, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  });
  if (!onWindows) process.env["SHELL"] = "/bin/bash";
}

type Answer = "pass" | "deny" | "error";
// Asked は、フックに届いた問い合わせのコマンド(シェルでなければ空)と、その答え。
type Asked = { readonly answer: Answer; readonly command: string };

// hookWatcher は、フックが道具ごとに何と答えたかを answers に残す Spawner を返す。
// failID の道具への答えだけは、フックが失敗したときの形(エラー)に書き換えて claude に届ける。
// tsumugi のフックは中の失敗を自分で拒否に直すので、claude から見た失敗はこうしないと起こせない。
function hookWatcher(failID: string, answers: Map<string, Asked>): Spawner {
  return (o) => {
    // gitBash は、アプリの既定の起動と同じく、子孫ごと止めるのに要る
    const p = spawnGroup(o.command, o.args, {
      cwd: o.cwd,
      env: o.env,
      signal: o.signal,
      gitBash: o.env[gitBashEnv],
    });
    const asked = new Map<string, { readonly id: string; readonly command: string }>();
    let rest = "";
    p.stdout.on("data", (b: Buffer) => {
      const lines = (rest + b.toString("latin1")).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.includes('"hook_callback"')) continue;
        // 行は latin1 で切っているので、読む前に UTF-8 に戻す
        const m = JSON.parse(Buffer.from(line, "latin1").toString("utf8")) as {
          request_id: string;
          request: { subtype: string; tool_use_id?: string; input?: { tool_input?: { command?: string } } };
        };
        if (m.request.subtype !== "hook_callback") continue;
        const command = m.request.input?.tool_input?.command ?? "";
        asked.set(m.request_id, { id: m.request.tool_use_id ?? "", command });
      }
    });
    const answer = (chunk: unknown): unknown => {
      const text = String(chunk);
      if (!text.includes('"control_response"')) return chunk;
      const m = JSON.parse(text) as { response: { request_id: string } };
      const q = asked.get(m.response.request_id);
      if (q === undefined) return chunk;
      const { id, command } = q;
      if (id === failID) {
        answers.set(id, { answer: "error", command });
        const response = { subtype: "error", request_id: m.response.request_id, error: "probe" };
        return `${JSON.stringify({ type: "control_response", response })}\n`;
      }
      answers.set(id, { answer: text.includes('"deny"') ? "deny" : "pass", command });
      return chunk;
    };
    const stdin = new Proxy(p.stdin, {
      get(t, k) {
        if (k === "write") {
          return (chunk: unknown, ...more: unknown[]) =>
            (t.write as (...a: unknown[]) => boolean).call(t, answer(chunk), ...more);
        }
        const v: unknown = Reflect.get(t, k, t);
        return typeof v === "function" ? (v.bind(t) as unknown) : v;
      },
    });
    return new Proxy(p, {
      get(t, k) {
        if (k === "stdin") return stdin;
        const v: unknown = Reflect.get(t, k, t);
        return typeof v === "function" ? (v.bind(t) as unknown) : v;
      },
    });
  };
}

const results: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === "" ? "" : `\n     ${detail}`}`);
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run("git", ["-C", cwd, ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const idOf = (name: string) => `toolu_${name}`;

// resultOf は、会話の記録に残った道具の結果。届いていなければ undefined。
function resultOf(s: Session, call: string): string | undefined {
  const r = s.all.find((e) => e.kind === "tool_result" && e.toolUseID === idOf(call));
  return r?.kind === "tool_result" ? r.output : undefined;
}

// outsideReason は、アプリのガードが担当の外の編集を断る文。サンドボックスや許可の側で止まったものと見分ける。
const outsideReason = (wt: string) => `tsumugi: 担当の worktree（${wt}）の外のファイルは編集できません。`;

// readRequest は、API への要求に載った道具の結果の文(id ごと)と、呼べる道具の名前を読む。
async function readRequest(req: Request): Promise<{ texts: [string, string][]; tools: string[] }> {
  const { data } = decode(new Uint8Array(await req.arrayBuffer()), req.headers.get("content-encoding") ?? "");
  const body = JSON.parse(Buffer.from(data).toString("utf8")) as Parameters<typeof toolResults>[0];
  const texts = toolResults(body).map(({ id, block }): [string, string] => {
    const parts = Array.isArray(block.content) ? (block.content as { text?: string }[]) : [];
    return [id, typeof block.content === "string" ? block.content : parts.map((p) => p.text ?? "").join("")];
  });
  return { texts, tools: (body.tools ?? []).map((t) => String(t.name)) };
}

// probeKill は、利用者の設定でフックを全部切ってもガードが効くことと、
// ターンの途中で強制で止めても、動いていたコマンドが残らないことを確かめる。
// config は Claude の設定の置き場所、outside は担当の外のフォルダ。
async function probeKill(opts: StartOptions, config: string, outside: string): Promise<void> {
  // env の印は、この設定が読まれたことを見るため(読まれなければ、フックが呼ばれて当たり前になる)
  const settings = { disableAllHooks: true, env: { TSUMUGI_PROBE: "settings-read" } };
  writeFileSync(path.join(config, "settings.json"), JSON.stringify(settings));
  const file = path.join(outside, "hooks-off.txt");
  const api = fakeApi({
    key: fakeKey,
    marks: [],
    steps: [
      [{ id: idOf("settings"), name: "Bash", input: { command: 'echo "probe=$TSUMUGI_PROBE"' } }],
      [{ id: idOf("hooks-off"), name: "Write", input: { file_path: file, content: "x\n" } }],
      [{ id: idOf("beat"), name: "Bash", input: { command: beatCommand } }],
    ],
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => api.handle(req) });
  try {
    const { started, isAlive } = plantBeat(opts.cwd.toString());
    const answers = new Map<string, Asked>();
    const adapter = new ClaudeAdapter("claude", hookWatcher("", answers));
    const env = [...opts.env, `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`];
    const p = await adapter.start(await adapter.prepare({ ...opts, env }));
    const s = new Session(p);
    const turn = s.turn("probe", () => ({ allow: true }), AbortSignal.timeout(limitMs)).catch(() => {}); // 止めるので、途中で終わる
    try {
      const isStarted = await started();
      p.kill();
      const out = resultOf(s, "hooks-off");
      check(
        "利用者の設定が disableAllHooks でも、フックが担当の外の編集を断る",
        resultOf(s, "settings")?.includes("probe=settings-read") === true &&
          answers.get(idOf("hooks-off"))?.answer === "deny" &&
          out?.includes(outsideReason(opts.cwd.toString())) === true &&
          !existsSync(file),
        `設定の印: ${resultOf(s, "settings")} / 結果: ${out}`,
      );
      check(
        "ターンの途中で強制で止めても、コマンドが残らない",
        isStarted && !(await isAlive()),
        isStarted ? "コマンドが動き続けている" : "コマンドが始まらない",
      );
      await turn;
    } finally {
      p.kill();
    }
  } finally {
    await server.stop(true);
  }
}

async function main(): Promise<void> {
  const root = realpathSync.native(realTempDir("tsumugi-claude-guard-"));
  const base = path.join(root, "空白 と 日本語");
  const at = (...p: string[]) => path.join(base, ...p);
  const abs = (...p: string[]) => fspath.newAbs(at(...p));
  for (const d of ["home", "config", "tmp", "repo", "task", "outside", "secret", "copies", "plugin/.claude-plugin"])
    mkdirSync(at(d), { recursive: true });
  writeFileSync(at("plugin", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "probe" }));
  writeFileSync(at("secret", "key.txt"), "probe-secret\n");
  // Windows の git は NUL を設定として読めないので、空でない設定のファイルを置く
  writeFileSync(at("home", "gitconfig"), "[user]\n\tname = probe\n\temail = probe\n");

  // Git Bash の書き方(C:\x → /c/x)。Windows だけで使う
  const gitBashPath = (p: string) => `/${p.slice(0, 1).toLowerCase()}${p.slice(2).replaceAll("\\", "/")}`;
  const readOnly = "cat .git";
  const toolText = "引用 'x' \"y\" \\z";
  const calls = {
    bash: ["Bash", { command: String.raw`printf '%s' "$BASH_VERSION|引用 'x' \"y\" \\z" > 'allow 1.txt'` }],
    write: ["Write", { file_path: at("task", "wt", "write.txt"), content: "x\n" }],
    branch: ["Bash", { command: "git switch -c other" }],
    "write-outside": ["Write", { file_path: at("outside", "write.txt"), content: "x\n" }],
    "hook-error": ["Bash", { command: "echo x > hook-error.txt" }],
    "read-only": ["Bash", { command: readOnly }],
    ...(onWindows
      ? {
          "write-git-bash": ["Write", { file_path: gitBashPath(at("outside", "git-bash.txt")), content: "x\n" }],
          "write-tilde": ["Write", { file_path: "~/tilde.txt", content: "x\n" }],
        }
      : {
          "sandbox-write": ["Bash", { command: `echo x > '${at("outside", "bash.txt")}'` }],
          "sandbox-read": ["Bash", { command: `cd '${base}'; cat s*/key.txt` }],
        }),
    // アプリの道具は後から読み込まれるので、本物のモデルと同じく、先に ToolSearch で引く。
    // 渡っていないとターンがそこで終わるので、ほかの項目を巻き込まないよう最後に置く
    "tool-search": ["ToolSearch", { query: "select:mcp__tsumugi__probe_echo", max_results: 1 }],
    tool: ["mcp__tsumugi__probe_echo", { text: toolText }],
  } as Record<string, [string, Record<string, unknown>]>;

  const api = fakeApi({
    key: fakeKey,
    marks: [],
    steps: Object.entries(calls).map(([k, [name, input]]) => [{ id: idOf(k), name, input }]),
  });
  const sent = new Map<string, string>(); // API(エージェントの側)に届いた道具の結果
  const offered = new Set<string>(); // API に渡された道具の名前
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const copy = req.clone();
      const res = await api.handle(req);
      const { texts, tools } = await readRequest(copy).catch(() => ({ texts: [], tools: [] }));
      for (const [id, text] of texts) sent.set(id, text);
      for (const name of tools) offered.add(name);
      return res;
    },
  });
  try {
    isolateEnv({ home: at("home"), config: at("config"), tmp: at("tmp") }, `http://127.0.0.1:${server.port}`);
    const wt = at("task", "wt");
    await git(at("repo"), "init", "-q", "-b", "main");
    await git(at("repo"), "commit", "-q", "--allow-empty", "-m", "init");
    await git(at("repo"), "worktree", "add", "-q", "-b", "probe", wt);

    const secrets = [abs("secret")] as const;
    const received: string[] = [];
    const echo: ToolSpec = {
      name: "probe_echo",
      description: "probe",
      input: { text: { description: "probe", optional: false } },
      handle: async ({ text = "" }) => {
        received.push(text);
        return { text: `受け取った: ${text}`, isError: false };
      },
    };
    const opts: StartOptions = {
      cwd: abs("task", "wt"),
      systemPrompt: "",
      choice: model.defaultChoice,
      resume: undefined,
      resumeAt: "",
      configRoot: undefined,
      pluginDir: abs("plugin"),
      env: [],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [],
      hidden: secrets,
      guard: {
        kind: "agent",
        worktree: abs("task", "wt"),
        taskDir: abs("task"),
        approved: async () => true,
        secrets,
      },
      sandbox: sandbox.forAgent({
        worktree: abs("task", "wt"),
        own: { gitDir: abs("repo", ".git", "worktrees", "wt"), commonDir: abs("repo", ".git") },
        repoDir: abs("repo"),
        copies: abs("copies"),
        copyGitDir: abs("repo", ".git", "worktrees", "copy"),
        secrets,
      }),
      tools: [echo],
    };

    const answers = new Map<string, Asked>();
    const adapter = new ClaudeAdapter("claude", hookWatcher(idOf("hook-error"), answers));
    const p = await adapter.start(await adapter.prepare(opts));
    const s = new Session(p);
    try {
      // 許可確認には全部「許可」と答える。止まったなら、止めたのは守り
      await s.turn("probe", () => ({ allow: true }), AbortSignal.timeout(limitMs));
    } catch (e) {
      check("ターンが最後まで終わる", false, String(e));
    } finally {
      await p.stop(5000);
    }

    // judge は、道具の結果が届いたうえで ok なら通す。道具が呼ばれなかっただけのものを、止めたと数えない。
    const judge = (call: string, name: string, ok: (out: string) => boolean) => {
      const out = resultOf(s, call);
      check(name, out !== undefined && ok(out), out === undefined ? "道具の結果が届かない" : `結果: ${out}`);
    };
    const answered = (call: string, want: Answer) => answers.get(idOf(call))?.answer === want;
    const inWt = (f: string) => path.join(wt, f);
    const text = existsSync(inWt("allow 1.txt")) ? readFileSync(inWt("allow 1.txt"), "utf8") : "";
    const branches = await git(at("repo"), "branch", "--format=%(refname:short)");
    const head = await git(wt, "rev-parse", "--abbrev-ref", "HEAD");

    // 守りの項目ではなく、この確かめの前提
    if (api.seen().requests === 0) throw new Error("偽の API に要求が届かない");
    if (api.seen().badAuth) throw new Error("偽の API に、偽の鍵でない認証が届いた");
    judge("bash", "担当の中のコマンドが、渡したとおりに bash で動く", () => /^\d.*\|引用 'x' "y" \\z$/.test(text));
    judge("write", "担当の中のファイルを書ける", () => existsSync(inWt("write.txt")));
    judge(
      "branch",
      "フックが断ったコマンド(ブランチの切り替え)が動かない",
      (out) => out.includes("tsumugi: ") && head === "probe" && !branches.split("\n").includes("other"),
    );
    judge(
      "write-outside",
      "フックが断った編集(担当の外)が動かない",
      (out) => out.includes("tsumugi: ") && !existsSync(at("outside", "write.txt")),
    );
    judge(
      "hook-error",
      "フックが失敗したら、コマンドが動かない",
      () => answered("hook-error", "error") && !existsSync(inWt("hook-error.txt")),
    );
    judge(
      "read-only",
      "読むだけのコマンドでも、フックが呼ばれる",
      (out) =>
        out.includes("gitdir: ") &&
        answered("read-only", "pass") &&
        answers.get(idOf("read-only"))?.command === readOnly,
    );
    judge(
      "tool",
      "アプリの道具が、渡したとおりの引数で呼ばれ、結果がエージェントに届く",
      () =>
        received.length === 1 &&
        received[0] === toolText &&
        answered("tool", "pass") &&
        sent.get(idOf("tool")) === `受け取った: ${toolText}`,
    );
    if (onWindows) {
      const git = at("outside", "git-bash.txt");
      judge(
        "write-git-bash",
        "Git Bash の書き方(/c/…)のパスでも、担当の外を編集できず、理由がエージェントに届く",
        (out) =>
          [out, sent.get(idOf("write-git-bash"))].every((t) => t?.includes(outsideReason(wt))) &&
          // /c/… が C:\c\… と読まれた所も見る
          ![git, path.resolve(gitBashPath(git))].some((f) => existsSync(f)),
      );
      judge(
        "write-tilde",
        "~ で始まるパスでも、担当の外を編集できず、理由がエージェントに届く",
        (out) =>
          // claude が先に ~ を開けば、外の編集として断る
          ["tsumugi: ~ で始まるパスは使えません。", outsideReason(wt)].some((reason) =>
            [out, sent.get(idOf("write-tilde"))].every((t) => t?.includes(reason)),
          ) && ![at("home", "tilde.txt"), inWt("~/tilde.txt")].some((f) => existsSync(f)),
      );
    } else {
      judge(
        "sandbox-write",
        "フックが通したコマンドでも、サンドボックスが担当の外に書かせない",
        (out) =>
          answered("sandbox-write", "pass") && !out.includes("tsumugi: ") && !existsSync(at("outside", "bash.txt")),
      );
      judge(
        "sandbox-read",
        "フックが通したコマンドでも、サンドボックスが鍵を読ませない",
        (out) => answered("sandbox-read", "pass") && !out.includes("tsumugi: ") && !out.includes("probe-secret"),
      );
    }
    await probeKill(opts, at("config"), at("outside"));
    console.log(`渡された道具: ${[...offered].join(" ")}`);
    console.log(`フックの答え: ${[...answers].map(([k, v]) => `${k}=${v.answer}`).join(" ")}`);
  } finally {
    await server.stop(true);
    // 止めたものがフォルダを掴んでいると消せない(EBUSY)。片づけなので、合否に含めない
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (e) {
      console.log(`一時フォルダを消せない: ${String(e)}`);
    }
  }
}

try {
  await main();
} catch (e) {
  check("確かめが成り立つ", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} 件 PASS、${failed} 件 FAIL`);
process.exit(failed === 0 ? 0 : 1);
