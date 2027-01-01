// Codex の守り。道具の呼び出しを PreToolUse のフックでアプリに問い合わせ、共通のガード(../guard.ts)で判定する。
// Codex のフックは外のコマンドなので、小さなスクリプトを起こし、Unix のソケット(Windows は名前付きパイプ)でアプリにつなぐ。
// 確かめられないときは、スクリプトも受け手も拒否に倒す(fail closed)。
import { randomBytes } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import type { StartOptions } from "../../../app/session/cli";
import { ConflictError, errorText, quote } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import type { GuardScope } from "../../../domain/guard/guard";
import { writable } from "../../../domain/sandbox/sandbox";
import { trimSpace } from "../../../domain/strings";
import { lookPath, mergeEnv, run, withTimeout } from "../../proc/proc";
import { envOf } from "../claude/options";
import { gitBash } from "../gitbash";
import { checkTool, reasonFailed, reasonUnreadable } from "../guard";
import { agentSockets } from "../sandbox";
import { type Obj, obj, str } from "./json";
import { patchPaths } from "./patch";
import { agentGitDirs, profileArgs, profileName, readConfig } from "./profile";
import { rulesDenial, rulesDirs } from "./rules";
import { psQuote, wrapCommand } from "./shell";
import { toml } from "./toml";

// codex の hooks/list が返すフックのうち、信頼の指定に使う項目。
export type HookInfo = {
  readonly key: string;
  readonly source: string;
  readonly currentHash: string;
  readonly trustStatus: string;
  readonly enabled: boolean;
};

// フックで断った道具の呼び出し。codex はこれを知らせてこないので、会話の記録に出すために渡す。
export type Denied = {
  readonly turnID: string;
  readonly toolUseID: string;
  readonly tool: string; // フックに届く名前(Bash、apply_patch など)
  readonly input: Obj;
  readonly reason: string;
};

// 起動 1 回分の守り。codex のプロセスが終わったら close する。
export type LaunchGuard = {
  // app-server に足す引数。フックはまだ信頼されていないので、hooks/list で調べて trustArgs の引数も足して起こし直す。
  readonly args: readonly string[];
  // thread/start と thread/resume の permissions に渡す名前。undefined なら縛らない。
  readonly profile: string | undefined;
  // このアプリのフックを信頼させる引数。一覧に無いか、ほかのフックが判定を崩しうるなら投げる。
  trustArgs(hooks: readonly HookInfo[]): readonly string[];
  // 断るたびに、codex に答える前に呼ぶ関数を決める。覚えるのは 1 つだけ。
  onDenied(listener: (d: Denied) => void): void;
  close(): Promise<void>;
};

// 守りを用意できなければ投げる。取り消しは signal.reason で投げる。同じエージェントで続けて呼んでもよい。
export type OpenGuard = (opts: StartOptions, signal?: AbortSignal) => Promise<LaunchGuard>;

// 判定の上限。短い順に、受け手 → スクリプト → codex で切れ、どこで切れても拒否になる。
const judgeTimeout = 20_000;
const scriptTimeout = 25_000;
const hookTimeoutSeconds = 30;

// フックの入力の上限。パッチは道具の入力ごと届く。
const maxRequest = 16 * 1024 * 1024;
// 本文の長さの桁の上限。
const maxLengthDigits = 10;

// macOS の sockaddr_un に入るパスの長さ(終わりの 0 を除く)。
const maxSocketPath = 103;

const isWindows = process.platform === "win32";

// フックが動かすスクリプト。標準入力を <バイト数>\n を付けて送り、返った JSON のとおりに終わる。
// パイプでは片側だけを閉じられないので、終わりを長さで伝える。
// 0 で終わるのは、受け手が許したときだけ。2 のほかの終わり方も、codex が onFailure で拒否にする。
const script = `const net = require("node:net");
const chunks = [];
const fail = (reason) => {
  try { require("node:fs").writeSync(2, reason + "\\n"); } catch {}
  process.exit(2);
};
const failed = () => fail(${JSON.stringify(reasonFailed)});
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
setTimeout(failed, ${scriptTimeout});
process.stdin.on("data", (b) => chunks.push(b));
process.stdin.on("end", () => {
  const body = Buffer.concat(chunks);
  const got = [];
  const sock = net.connect(process.argv[2]);
  sock.on("error", failed);
  sock.on("connect", () => { sock.write(body.length + "\\n"); sock.write(body); });
  sock.on("data", (b) => got.push(b));
  sock.on("close", () => {
    const r = JSON.parse(Buffer.concat(got).toString("utf8"));
    if (r.code !== 0 || typeof r.out !== "string") return fail(r.err || ${JSON.stringify(reasonFailed)});
    process.stdout.write(r.out, () => process.exit(0));
  });
});
`;

// スクリプトに返す答え。
type Reply = { readonly code: 0 | 2; readonly out: string; readonly err: string };
const pass = (out = ""): Reply => ({ code: 0, out, err: "" });
const deny = (reason: string): Reply => ({ code: 2, out: "", err: reason });

const reasonRemote = "tsumugi: ほかのマシンで動く道具は使えません。";
const reasonPatch = "tsumugi: パッチの形が読めません。";
const reasonTooLong = "tsumugi: コマンドが長すぎます。スクリプトのファイルに書いてから実行してください。";

const cannotStart = (why: string, e?: unknown) =>
  new ConflictError(`Codex のガードを用意できないため、起動できません。${why}`, { cause: e });

// Windows でだけ、ガードが許したシェルのコマンドにすること。
// denial で利用者の rules と照らし(止めるなら理由)、bash の場所の Git Bash で動かす形に書き換えさせる。
export type Rewrite = {
  readonly bash: string;
  denial(command: string, signal?: AbortSignal): Promise<string | undefined>;
};

// judgeHook は codex のフックの入力(JSON)を判定し、フックの答えを返す。
export async function judgeHook(
  body: string,
  scope: GuardScope,
  rewrite: Rewrite | undefined,
  signal?: AbortSignal,
): Promise<Reply> {
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return deny(reasonUnreadable);
  }
  if (typeof input !== "object" || input === null) return deny(reasonUnreadable);
  const rec = input as Record<string, unknown>;
  const { tool_name: tool, tool_input: args, cwd } = rec;
  if (rec["hook_event_name"] !== "PreToolUse" || typeof tool !== "string" || typeof cwd !== "string") {
    return deny(reasonUnreadable);
  }
  // 手元のパスとして判定できない
  if (rec["tool_target_is_remote"] === true) return deny(reasonRemote);
  if (tool !== "Bash" && tool !== "apply_patch") {
    const v = await checkTool(scope, tool, args, cwd, signal);
    return v.deny ? deny(v.reason) : pass();
  }
  const command = (args as { command?: unknown } | null | undefined)?.command;
  if (typeof command !== "string") return deny(reasonUnreadable);
  if (tool === "apply_patch") {
    const paths = patchPaths(command);
    if (paths === undefined || paths.includes("")) return deny(reasonPatch);
    for (const p of new Set(paths)) {
      const v = await checkTool(scope, "Edit", { file_path: p }, cwd, signal);
      if (v.deny) return deny(v.reason);
    }
    return pass();
  }
  const v = await checkTool(scope, tool, { command }, cwd, signal);
  if (v.deny) return deny(v.reason);
  if (rewrite === undefined) return pass();
  const denied = await rewrite.denial(command, signal);
  if (denied !== undefined) return deny(denied);
  const wrapped = wrapCommand(rewrite.bash, command);
  if (wrapped === undefined) return deny(reasonTooLong);
  return pass(
    ascii({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { command: wrapped },
      },
    }),
  );
}

// deniedOf は断ったフックの入力を読む。道具の呼び出しとして読めなければ undefined。
function deniedOf(body: string, reason: string): Denied | undefined {
  let input: Obj;
  try {
    input = obj(JSON.parse(body));
  } catch {
    return undefined;
  }
  const tool = str(input["tool_name"]);
  if (tool === "") return undefined;
  return {
    turnID: str(input["turn_id"]),
    toolUseID: str(input["tool_use_id"]),
    tool,
    input: obj(input["tool_input"]),
    reason,
  };
}

// 途中の文字コードの変換で崩れないよう、ASCII だけの JSON にする。
function ascii(v: unknown): string {
  return JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// hookCommand は codex のフックに書くコマンド。codex は既定のシェルに渡す(macOS は zsh などの -c、Windows は PowerShell の -Command)。
// 違うシェル(Windows の cmd など)に渡っても、構文の誤りで 0 でない終わり方をし、道具は拒否される。
// 先に dir へ移るのは、bun が作業フォルダの bunfig.toml(preload で任意のコードを動かせる)を読むため。移れなければそこで止める。
export function hookCommand(
  dir: string,
  bun: string,
  file: string,
  address: string,
  windows: boolean = isWindows,
): string {
  const quoted = windows ? psQuote : (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const cmd = [bun, file, address].map(quoted).join(" ");
  if (!windows) return `cd ${quoted(dir)} && exec ${cmd}`;
  // PowerShell が間に入って出力を読み直しても、断る理由の日本語が崩れないようにする
  const utf8 = "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false";
  return `${utf8}; Set-Location -LiteralPath ${quoted(dir)} -ErrorAction Stop; & ${cmd}`;
}

// trustHook は LaunchGuard.trustArgs の中身。
// Windows では、ほかの PreToolUse のフックがあると投げる。書き換えが重なると最後に終わったものが勝ち、
// 判定したコマンドと違うものが、Git Bash でなく PowerShell で動きうる。
export function trustHook(hooks: readonly HookInfo[], windows: boolean = isWindows): string[] {
  const [own, ...more] = hooks.filter((h) => h.source === "sessionFlags");
  if (own === undefined || more.length > 0) throw cannotStart("Codex がガードのフックを読み込んでいません");
  if (windows) {
    const other = hooks.find(
      (h) =>
        h !== own &&
        h.enabled &&
        (h.trustStatus === "trusted" || h.trustStatus === "managed") &&
        /:pre_tool_use:\d+:\d+$/.test(h.key),
    );
    if (other !== undefined) {
      const place = other.key.replace(/:pre_tool_use:\d+:\d+$/, "");
      throw cannotStart(`Codex の設定の PreToolUse のフックと一緒に使えません。${quote(place)} から外してください`);
    }
  }
  return ["-c", `hooks.state=${toml({ [own.key]: { trusted_hash: own.currentHash, enabled: true } })}`];
}

// newOpenGuard は OpenGuard を作る。dir は口とスクリプトの置き場所(アプリのデータの置き場所の下の、短い名前)。
// bin と ssh はコマンドの名前かパス、bun はフックのスクリプトを動かす bun。
export function newOpenGuard(o: {
  readonly dir: fspath.Abs;
  readonly bin?: string;
  readonly ssh?: string;
  readonly bun?: string;
}): OpenGuard {
  const { dir, bin = "codex", ssh = "ssh", bun = process.execPath } = o;
  return async (opts, signal) => {
    signal?.throwIfAborted();
    const scope = opts.guard;
    if (scope === undefined) throw new Error("ガードの範囲の無い起動には、Codex の守りを用意できません");
    const env = mergeEnv(envOf(opts.env));
    const rules = { bin, dirs: rulesDirs(env), cwd: dir.toString(), env };
    const rewrite: Rewrite | undefined = isWindows
      ? { bash: gitBash(), denial: (command, s) => rulesDenial(rules, command, s) }
      : undefined;
    await mkdir(dir.toString(), { recursive: true, mode: 0o700 });
    await chmod(dir.toString(), 0o700);

    // ソケットのパスに上限があるので、長さは推測もぶつかりもしない範囲で短くする
    const name = randomBytes(12).toString("base64url");
    const file = dir.join(`${name}.js`).toString();
    const address = isWindows ? `\\\\.\\pipe\\tsumugi-${name}` : dir.join(name).toString();
    if (!isWindows && Buffer.byteLength(address) > maxSocketPath) {
      throw cannotStart(`アプリのデータの置き場所のパスが長すぎます(${quote(dir.toString())})`);
    }
    // 自己検査の入力。codex の入力とは、起動ごとの乱数で見分ける
    const probe = JSON.stringify({ probe: randomBytes(16).toString("hex") });
    const probed = ascii({ ok: "はい" });
    let onDenied: (d: Denied) => void = () => {};
    const receiver = new Receiver(
      (body, s) => (body === probe ? Promise.resolve(pass(probed)) : judgeHook(body, scope, rewrite, s)),
      (body, reason) => {
        const d = deniedOf(body, reason);
        if (d !== undefined) onDenied(d);
      },
    );
    const close = async () => {
      await receiver.close();
      await Promise.all([file, ...(isWindows ? [] : [address])].map((f) => rm(f, { force: true })));
    };
    try {
      await writeFile(file, script, { mode: 0o600, flag: "wx" });
      await receiver.listen(address);
      const command = hookCommand(dir.toString(), bun, file, address);
      if (isWindows) await selfTest(command, probe, probed, env, signal);
      const hook = { type: "command", command, timeout: hookTimeoutSeconds, onFailure: "block" };
      const args = ["-c", `hooks.PreToolUse=${toml([{ hooks: [hook] }])}`, "--enable", "hooks"];
      // PowerShell にプロファイルを読ませない(エージェントが書き換えると、Git Bash の前にその中身が動く)
      if (isWindows) args.push("-c", "allow_login_shell=false");
      // Windows ではサンドボックスを使わない(Claude と同じ)
      const sandboxed = !isWindows && opts.sandbox !== undefined;
      if (opts.sandbox !== undefined && sandboxed) {
        const agent = scope.kind === "agent";
        const own = agent ? [scope.worktree] : (await scope.current(signal)).own;
        const git = agent ? writable(agentGitDirs(opts.sandbox)) : [];
        const config = await readConfig(bin, dir.toString(), env, signal);
        args.push(
          ...(await profileArgs(
            {
              scope: { ...opts.sandbox, allowWrite: [...opts.sandbox.allowWrite, ...git] },
              worktrees: own,
              cwd: opts.cwd,
              hidden: dir,
              env: { home: homedir(), env, sockets: await agentSockets(ssh) },
            },
            config,
          )),
        );
      }
      signal?.throwIfAborted();
      return {
        args,
        profile: sandboxed ? profileName : undefined,
        trustArgs: (hooks) => trustHook(hooks),
        onDenied: (listener) => {
          onDenied = listener;
        },
        close,
      };
    } catch (e) {
      await close();
      if (signal?.aborted) throw signal.reason;
      throw e instanceof ConflictError ? e : cannotStart("アプリのログを確かめてください", e);
    }
  };
}

// hookArgs は、codex が Windows でフックを起こすときに PowerShell へ渡す引数。後ろの行は codex が足すもの。
export function hookArgs(command: string): string[] {
  const exit = "if ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1";
  return ["-NoProfile", "-Command", `${command}\n${exit}`];
}

// codex が Windows でフックを起こすのと同じ形で 1 度動かし、答えがそのまま届くことを確かめる。
// codex は、0 で終わったフックの読めない出力を捨てて元のコマンドを通すので、余計な出力が混ざるだけで、
// 書き換えが外れて PowerShell で動いてしまう。
async function selfTest(
  command: string,
  input: string,
  want: string,
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<void> {
  let got: string;
  try {
    const r = await run(powerShell(env), hookArgs(command), {
      env,
      stdin: input,
      signal: withTimeout(signal, hookTimeoutSeconds * 1000),
    });
    got = r.code === 0 ? trimSpace(r.stdout) : `exit ${r.code}: ${r.stderr}`;
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    got = errorText(e);
  }
  if (got === want) return;
  console.warn("Codex のフックの確かめに失敗しました", { got: got.slice(0, 2000) });
  throw cannotStart("フックが正しく動きません。PowerShell が動くかを確かめてください");
}

// codex と同じ順で選ぶ(pwsh があれば pwsh)。
function powerShell(env: Readonly<Record<string, string>>): string {
  try {
    return lookPath("pwsh", env);
  } catch {
    return "powershell";
  }
}

// スクリプトからの問い合わせを受ける口。接続 1 つで 1 回だけ答える。
class Receiver {
  readonly #server: Server;
  readonly #socks = new Set<Socket>();
  readonly #judge: (body: string, signal: AbortSignal) => Promise<Reply>;
  readonly #onDenied: (body: string, reason: string) => void;

  // onDenied は、断りを答える前に呼ぶ。
  constructor(
    judge: (body: string, signal: AbortSignal) => Promise<Reply>,
    onDenied: (body: string, reason: string) => void,
  ) {
    this.#judge = judge;
    this.#onDenied = onDenied;
    // 受け取ったあとに相手が書く側を閉じても、答えを返せるようにする
    this.#server = createServer({ allowHalfOpen: true }, (s) => this.#accept(s));
  }

  listen(address: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(address, () => {
        this.#server.off("error", reject);
        this.#server.on("error", (e) => console.warn("Codex のフックの口のエラー", { err: errorText(e) }));
        resolve();
      });
    });
  }

  // 答えていない接続も切る(スクリプトは拒否で終わる)。開いていなくてもよい。
  close(): Promise<void> {
    for (const s of this.#socks) s.destroy();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  #accept(s: Socket): void {
    this.#socks.add(s);
    s.on("close", () => this.#socks.delete(s));
    s.on("error", () => s.destroy());
    // 送り切らない相手をいつまでも待たない
    s.setTimeout(scriptTimeout, () => s.destroy());
    const chunks: Buffer[] = [];
    let size = 0;
    // 本文の始まりと終わりの位置。長さの行が届くまでは undefined
    let body: { readonly start: number; readonly end: number } | undefined;
    const onData = (b: Buffer) => {
      chunks.push(b);
      size += b.length;
      if (body === undefined) {
        const head = Buffer.concat(chunks);
        const nl = head.indexOf("\n");
        if (nl < 0 && size <= maxLengthDigits) return;
        const length = nl < 0 || nl > maxLengthDigits ? Number.NaN : Number(head.subarray(0, nl).toString("latin1"));
        if (!(length <= maxRequest)) {
          s.destroy();
          return;
        }
        body = { start: nl + 1, end: nl + 1 + length };
      }
      if (size < body.end) return;
      s.off("data", onData);
      void this.#answer(s, Buffer.concat(chunks).subarray(body.start, body.end).toString("utf8"));
    };
    s.on("data", onData);
  }

  async #answer(s: Socket, body: string): Promise<void> {
    const signal = AbortSignal.timeout(judgeTimeout);
    // 判定が signal を見ない所で止まっても、上限で拒否を返す
    const late = new Promise<Reply>((resolve) =>
      signal.addEventListener("abort", () => resolve(deny(reasonFailed)), { once: true }),
    );
    const reply = await Promise.race([this.#judge(body, signal), late]).catch(() => deny(reasonFailed));
    if (reply.code !== 0) this.#onDenied(body, reply.err);
    s.end(JSON.stringify(reply));
  }
}
