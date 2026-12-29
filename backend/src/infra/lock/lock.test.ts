import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnGroup } from "../proc/proc";
import { acquire } from "./lock";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-lock-"));
  file = path.join(dir, "state", "headless.lock");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("外すまで、ほかは取れない。上限を過ぎたら投げる", async () => {
  const release = await acquire(file, 0);
  const e = await acquire(file, 0).catch((x: unknown) => x);
  expect((e as Error).message).toBe("いまの状態ではできません: 前に起動した tsumugi がまだ終わっていません");
  release();
  (await acquire(file, 0))();
  expect(readdirSync(path.dirname(file))).toEqual([]);
});

test("外されるのを待って取る", async () => {
  const release = await acquire(file, 0);
  const next = acquire(file, 5000);
  release();
  (await next)();
});

test("持ち主が終わっているか、壊れている印は外して取る", async () => {
  const gone = spawnGroup(process.execPath, ["-e", ""], { env: process.env });
  await new Promise((r) => gone.on("exit", r));
  (await acquire(file, 0))();
  for (const holder of [JSON.stringify({ pid: gone.pid, started: "" }), "{", ""]) {
    writeFileSync(file, holder);
    (await acquire(file, 0))();
  }
});

// 番号が使い回されていても、始まった時刻が違えば持ち主ではない
test.skipIf(process.platform !== "linux")("同じ番号の別のプロセスの印は外して取る", async () => {
  (await acquire(file, 0))();
  writeFileSync(file, JSON.stringify({ pid: process.pid, started: "1" }));
  (await acquire(file, 0))();
});

test("待つあいだの取り消しは signal.reason で投げる", async () => {
  const release = await acquire(file, 0);
  const ctrl = new AbortController();
  const reason = new Error("取り消し");
  const next = acquire(file, 5000, ctrl.signal);
  ctrl.abort(reason);
  await expect(next).rejects.toBe(reason);
  release();
});
