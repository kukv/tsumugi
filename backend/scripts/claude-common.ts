// claude-smoke.ts と claude-record.ts で共有する補助。本物の claude を起動するので、テストからは使わない。
// このスクリプトが書き込むのは一時ディレクトリ(と claude-record.ts の testdata/)だけで、利用者の dotfiles には書かない。
// ただし claude そのものは、普段どおり ~/.claude.json と ~/.claude/ に書きうる。
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type { Process } from "../src/app/session/cli";
import * as timeline from "../src/domain/timeline/timeline";
import type { Spawned, Spawner } from "../src/infra/agent/claude/process";
import { run, spawnGroup } from "../src/infra/proc/proc";

// cleanEnv は Claude Code の中から流したときに受け継ぐ変数を外す(Go の record_test.go の cleanEnv)。
// Finder から開いたアプリには無い変数なので、子の claude に渡さない。
// ただし利用者がログインに使う CLAUDE_CONFIG_DIR と CLAUDE_CODE_OAUTH_TOKEN は残す(外すとログインが無くなる)。
export function cleanEnv(): void {
  const keep = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]);
  for (const k of Object.keys(process.env)) {
    if ((k.startsWith("CLAUDE") && !keep.has(k)) || k === "AI_AGENT") delete process.env[k];
  }
}

const temps: string[] = [];

// realTempDir は一時ディレクトリを作り、リンクを解いた実体のパスを返す(macOS の /var → /private/var)。
export function realTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

// removeTemps は realTempDir で作ったものを全部消す。
export function removeTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

// git は利用者の git の設定を読まずに git を流す。失敗したら投げる。
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await run("git", ["-c", "user.name=tsumugi", "-c", "user.email=tsumugi", ...args], {
    cwd,
    env: { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout;
}

// gitRepo は dir を 1 コミットある git のリポにする(Go の record_test.go の gitRepo)。
export async function gitRepo(dir: string): Promise<void> {
  writeFileSync(path.join(dir, "README.md"), "# smoke\n");
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "add", "README.md");
  await git(dir, "commit", "-q", "-m", "init");
}

// Tee は起動した claude の stdin と stdout の写しと、終了コード。
export class Tee {
  readonly stdout: Buffer[] = [];
  readonly stdin: string[] = [];
  exitCode: number | null | undefined = undefined;

  // stdoutLines は stdout を行ごとに JSON として読んだもの(読めない行は飛ばす)。
  stdoutLines(): Record<string, unknown>[] {
    return jsonLines(Buffer.concat(this.stdout).toString("utf8"));
  }

  stdinLines(): Record<string, unknown>[] {
    return jsonLines(this.stdin.join(""));
  }
}

function jsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v: unknown = JSON.parse(line);
      if (typeof v === "object" && v !== null && !Array.isArray(v)) out.push(v as Record<string, unknown>);
    } catch {
      // 読めない行は捨てる
    }
  }
  return out;
}

// teeSpawner は claude を spawnGroup で起動し、stdin と stdout を tee に写す Spawner を返す。
// セッションは残さない(--no-session-persistence。~/.claude/projects に記録を書かせない)。
export function teeSpawner(tee: Tee): Spawner {
  return (o: SpawnOptions): Spawned => {
    const args = o.args.includes("--no-session-persistence") ? o.args : [...o.args, "--no-session-persistence"];
    const p = spawnGroup(o.command, args, { cwd: o.cwd, env: o.env, signal: o.signal });
    const out = new PassThrough();
    p.stdout.on("data", (c: Buffer) => {
      tee.stdout.push(c);
      out.write(c);
    });
    // waitDelay で元の stdout が壊されたときも、写しを閉じる
    const end = () => {
      if (!out.writableEnded) out.end();
    };
    p.stdout.on("end", end);
    p.stdout.on("close", end);
    p.stdout.on("error", (e) => out.destroy(e));
    p.on("exit", (code) => {
      tee.exitCode = code;
    });
    const stdin = new Proxy(p.stdin, {
      get(t, k) {
        if (k === "write") {
          return (chunk: unknown, ...rest: unknown[]) => {
            tee.stdin.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
            return (t.write as (...a: unknown[]) => boolean).call(t, chunk, ...rest);
          };
        }
        const v: unknown = Reflect.get(t, k, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    // stdout と stdin だけを写しに替え、ほか(kill・exit・stderr)は元のプロセスに任せる
    return new Proxy(p, {
      get(t, k) {
        if (k === "stdout") return out;
        if (k === "stdin") return stdin;
        const v: unknown = Reflect.get(t, k, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    }) as unknown as Spawned;
  };
}

// Session は 1 つの claude とターン単位で話す。
export class Session {
  readonly p: Process;
  readonly all: timeline.Event[] = [];
  readonly #it: AsyncIterator<timeline.Event>;

  constructor(p: Process) {
    this.p = p;
    this.#it = p.events()[Symbol.asyncIterator]();
  }

  // turn は text を送り、ターンの終わりまで読んで、そのターンの記録を返す。許可確認には decide の答えで返す。
  // onEvent があれば、届いた記録ごとに呼ぶ。signal が取り消されたら signal.reason で投げる。
  async turn(
    text: string,
    decide: (ev: timeline.Event) => { allow: boolean; message?: string },
    signal: AbortSignal,
    onEvent?: (ev: timeline.Event) => void,
  ): Promise<timeline.Event[]> {
    await this.p.sendUser(text);
    const got: timeline.Event[] = [];
    for (;;) {
      const r = await abortable(this.#it.next(), signal);
      if (r.done) throw new Error(`ターンの途中で claude が終わりました: ${quoteText(text)}`);
      const ev = r.value;
      got.push(ev);
      this.all.push(ev);
      logEvent(ev);
      onEvent?.(ev);
      if (timeline.isPermission(ev.kind)) {
        const d = decide(ev);
        console.log(`    → 許可確認に ${d.allow ? "許可" : "拒否"} で答える`);
        await this.p.respondPermission(ev.requestID, d.allow, ev.input, d.message ?? "スモークのため拒否");
      }
      if (timeline.isTurnEnd(ev.kind)) return got;
    }
  }

  // drain は claude が終わるまで記録を読み、届いた分を返す。signal が取り消されたら signal.reason で投げる。
  async drain(signal: AbortSignal): Promise<timeline.Event[]> {
    const got: timeline.Event[] = [];
    for (;;) {
      const r = await abortable(this.#it.next(), signal);
      if (r.done) return got;
      got.push(r.value);
      this.all.push(r.value);
      logEvent(r.value);
    }
  }
}

function quoteText(s: string): string {
  return JSON.stringify(s.length > 60 ? `${s.slice(0, 60)}…` : s);
}

function logEvent(ev: timeline.Event): void {
  const short = (v: unknown) => {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > 160 ? `${s.slice(0, 160)}…` : s;
  };
  switch (ev.kind) {
    case timeline.kindToolUse:
      console.log(`    [tool_use] ${ev.toolName} ${short(ev.input)}`);
      break;
    case timeline.kindToolResult:
      console.log(`    [tool_result${ev.isError ? " error" : ""}] ${short(ev.output)}`);
      break;
    case timeline.kindPermission:
      console.log(`    [permission_request] ${ev.toolName} ${short(ev.input)}`);
      break;
    case timeline.kindMessage:
    case timeline.kindTurnEnd:
    case timeline.kindError:
      console.log(`    [${ev.kind}] ${short(ev.text)}`);
      break;
    default:
      console.log(`    [${ev.kind}]`);
  }
}

// abortable は p を待つ。signal が先に取り消されたら signal.reason で投げる。
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
