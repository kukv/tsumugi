// process.test.ts と adapter.test.ts で共有する補助(テストを持たない)。
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Process, StartOptions } from "../../../app/session/cli";
import * as fspath from "../../../domain/fspath/fspath";
import * as model from "../../../domain/model/model";
import * as timeline from "../../../domain/timeline/timeline";
import type { ToolCache } from "./toolcache";

const temps: string[] = [];

// afterEach で呼ぶ。作った一時ディレクトリを消す。
export function removeTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

// テストごとの一時ディレクトリ。macOS の /var → /private/var をたどった実体のパスにする。
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-claude-")));
  temps.push(dir);
  return dir;
}

// 道具の専用のキャッシュの場所。呼ぶたびに別の一時ディレクトリにする。
export function tempToolCache(): ToolCache {
  const dir = tempDir();
  return { dir: path.join(dir, "agent-tools"), envFile: path.join(dir, "state", "agent-env.sh") };
}

// 起動の指定。作業場所は一時ディレクトリで、環境変数 TSUMUGI_FAKE=env-ok を足す。
export function startOpts(cwd: string = tempDir()): StartOptions {
  return {
    cwd: fspath.newAbs(cwd),
    systemPrompt: "あなたはエージェント",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    pluginDir: fspath.newAbs(cwd),
    env: ["TSUMUGI_FAKE=env-ok"],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    guard: undefined,
    sandbox: undefined,
    tools: [],
  };
}

// events() が閉じるまで読む。ms のうちに閉じなければ投げる。
export async function drain(p: Process, ms = 10_000): Promise<timeline.Event[]> {
  const evs: timeline.Event[] = [];
  const it = p.events()[Symbol.asyncIterator]();
  const until = Date.now() + ms;
  for (;;) {
    const left = until - Date.now();
    const r = await Promise.race([
      it.next(),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), Math.max(left, 0))),
    ]);
    if (r === "timeout") throw new Error(`events() が閉じない: ${evs.map((e) => e.kind).join(",")}`);
    if (r.done) return evs;
    evs.push(r.value);
  }
}

// pred に合う記録が来るまで読み、そこまでの記録を返す(閉じたら投げる)。
export async function until(
  it: AsyncIterator<timeline.Event>,
  pred: (ev: timeline.Event) => boolean,
  ms = 10_000,
): Promise<timeline.Event[]> {
  const evs: timeline.Event[] = [];
  const end = Date.now() + ms;
  for (;;) {
    const left = end - Date.now();
    const r = await Promise.race([
      it.next(),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), Math.max(left, 0))),
    ]);
    if (r === "timeout") throw new Error(`記録が来ない: ${evs.map((e) => e.kind).join(",")}`);
    if (r.done) throw new Error(`記録が来ないまま閉じた: ${evs.map((e) => e.kind).join(",")}`);
    evs.push(r.value);
    if (pred(r.value)) return evs;
  }
}

export function count(evs: readonly timeline.Event[], pred: (ev: timeline.Event) => boolean): number {
  return evs.filter(pred).length;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}

// サンドボックスの支度をしない(Linux の本物は、道具を探し、利用者のホームにフォルダを作る)。
export const noPrepare = async (): Promise<readonly string[]> => [];
