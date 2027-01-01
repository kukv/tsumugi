import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../../domain/fspath/fspath";
import { mergeEnv, run } from "../../proc/proc";
import { sweepLeftovers } from "./leftovers";

// ソケットを作れるか(サンドボックスの中では断られることがある)。
const canListen = await (async () => {
  if (process.platform === "win32") return false;
  const d = mkdtempSync(path.join(tmpdir(), "t-"));
  try {
    const s = await listen(path.join(d, "s"));
    await new Promise((r) => s.close(r));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
})();

function listen(address: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer((c) => c.destroy());
    s.once("error", reject);
    s.listen(address, () => resolve(s));
  });
}

// 口を開いたまま強制終了し、持ち主の居ない口を残す。
async function abandon(address: string): Promise<void> {
  const js = `require("node:net").createServer().listen(${JSON.stringify(address)}, () => process.kill(process.pid, "SIGKILL"))`;
  await run(process.execPath, ["-e", js], { env: mergeEnv({}) });
  if (!existsSync(address)) throw new Error("口が残っていません");
}

const alive = "AAAAAAAAAAAAAAAA";
const dead = "BBBBBBBBBBBBBBBB";
const alone = "CCCCCCCCCCCCCCCC";

describe.skipIf(!canListen)("sweepLeftovers", () => {
  let dir: string;
  let server: Server | undefined;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "t-"));
  });
  afterEach(async () => {
    await new Promise((r) => (server === undefined ? r(undefined) : server.close(r)));
    server = undefined;
    rmSync(dir, { recursive: true, force: true });
  });
  const sweep = (afterMs: number) => sweepLeftovers(fspath.newAbs(dir), new Date(Date.now() + afterMs));

  test("持ち主の居ない口とスクリプトだけを消し、使われている口と、知らないファイルは残す", async () => {
    server = await listen(path.join(dir, alive));
    await abandon(path.join(dir, dead));
    for (const n of [`${alive}.js`, `${dead}.js`, "memo.txt"]) writeFileSync(path.join(dir, n), "");
    await sweep(3_600_000);
    expect(readdirSync(dir).toSorted()).toEqual([alive, `${alive}.js`, "memo.txt"]);
  });

  test("口の無いスクリプトは、起動の途中かもしれないので、古いものだけを消す", async () => {
    writeFileSync(path.join(dir, `${alone}.js`), "");
    await sweep(0);
    expect(readdirSync(dir)).toEqual([`${alone}.js`]);
    await sweep(61_000);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("置き場所が無ければ、作らずに終わる", async () => {
    rmSync(dir, { recursive: true });
    await sweep(0);
    expect(existsSync(dir)).toBe(false);
  });
});
