// 同じ状態のファイルに 2 つのプロセスが書かないための、鍵のファイル。
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConflictError } from "../../domain/errors";

// 取り直すまでの間隔。
const pollMs = 200;

// acquire は file に自分の印(プロセスの番号と始まった時刻)を書き、外す関数を返す。
// ほかのプロセスが持っていれば、終わるのを ms まで待ち、過ぎたら ConflictError を投げる。持ち主がもういない印は外す。
// 取り消しは signal.reason で投げる。
export async function acquire(file: string, ms: number, signal?: AbortSignal): Promise<() => void> {
  const own = JSON.stringify({ pid: process.pid, started: await startedAt(process.pid) });
  const tmp = `${file}.${randomUUID()}`;
  await mkdir(path.dirname(file), { recursive: true });
  const until = performance.now() + ms;
  try {
    // 書きかけの印を読まれないよう、書き終えてから名前を付ける
    await writeFile(tmp, own, { mode: 0o600 });
    for (;;) {
      signal?.throwIfAborted();
      if (await claim(tmp, file)) return () => release(file, own);
      const holder = await read(file);
      if (holder !== undefined && !(await alive(holder))) await discard(file, holder);
      else if (performance.now() >= until) throw new ConflictError("前に起動した tsumugi がまだ終わっていません");
      else await new Promise((r) => setTimeout(r, pollMs));
    }
  } finally {
    await rm(tmp, { force: true });
  }
}

async function claim(tmp: string, file: string): Promise<boolean> {
  try {
    await link(tmp, file);
    return true;
  } catch (e) {
    if (codeOf(e) === "EEXIST") return false;
    throw e;
  }
}

async function read(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    if (codeOf(e) === "ENOENT") return undefined;
    throw e;
  }
}

// discard は持ち主のいない印を外す。見てから外すまでに、ほかのプロセスが取り直していたら戻す。
// 残る弱点: 3 つの起動が重なり、取り直された印を除けてから戻すまでのあいだに、もう 1 つが取ると、2 つが印を持つ。
// 塞ぐには、印を消さずに番号を上げて取り合う形への作り直しが要る。
async function discard(file: string, holder: string): Promise<void> {
  const aside = `${file}.${randomUUID()}`;
  try {
    await rename(file, aside);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return;
    throw e;
  }
  if ((await read(aside)) !== holder) await claim(aside, file);
  await rm(aside, { force: true });
}

// 終わる直前に呼ぶので、待たずに済むよう同期で外す。投げない(残っても、次に起動したものが外す)。
function release(file: string, own: string): void {
  try {
    if (readFileSync(file, "utf8") === own) unlinkSync(file);
  } catch {
    // もう無い
  }
}

async function alive(holder: string): Promise<boolean> {
  let pid: unknown;
  let started: unknown;
  try {
    ({ pid, started } = JSON.parse(holder) as { pid?: unknown; started?: unknown });
  } catch {
    return false;
  }
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    return codeOf(e) === "EPERM";
  }
  return (await startedAt(pid)) === started;
}

// startedAt は、同じ番号が使い回されたのを見分ける、プロセスの始まった時刻。Linux のほかでは分からないので空。
async function startedAt(pid: number): Promise<string> {
  if (process.platform !== "linux") return "";
  const stat = (await read(`/proc/${pid}/stat`)) ?? "";
  // 2 つ目の項目(名前)は空白も括弧も含みうるので、最後の ) のあとから数える。始まった時刻は 22 番目
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
}

function codeOf(e: unknown): unknown {
  return (e as { code?: unknown }).code;
}
