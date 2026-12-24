import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import * as logfile from "./logfile";

const temps: string[] = [];

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function logDir(): fspath.Abs {
  const d = mkdtempSync(path.join(tmpdir(), "tsumugi-logfile-"));
  temps.push(d);
  return fspath.newAbs(d).join("Logs", "tsumugi");
}

function write(dir: fspath.Abs, s: string): void {
  const f = logfile.open(dir);
  f.writeString(s);
  f.close();
}

function read(p: fspath.Abs): string {
  return readFileSync(p.toString(), "utf8");
}

describe("TestOpenAppends", () => {
  test("OpenAppends", () => {
    const dir = logDir();
    write(dir, "1\n");
    write(dir, "2\n");
    expect(read(dir.join("tsumugi.log"))).toBe("1\n2\n");
    // 小さいうちは分けない
    expect(statSync(dir.join("tsumugi.log.1").toString(), { throwIfNoEntry: false })).toBeUndefined();
    // Windows のファイルは Unix の権限を持たない(Perm は読み書きできるかだけを表す)
    const mode = statSync(dir.join("tsumugi.log").toString()).mode & 0o777;
    if (process.platform !== "win32") expect(mode.toString(8)).toBe("600");
  });
});

describe("TestOpenRotatesLargeLog", () => {
  test("OpenRotatesLargeLog", () => {
    const dir = logDir();
    write(dir, "消える\n");
    renameSync(dir.join("tsumugi.log").toString(), dir.join("tsumugi.log.1").toString());
    const big = "x".repeat(logfile.maxSize);
    write(dir, big);
    write(dir, "新しい\n");
    expect(read(dir.join("tsumugi.log"))).toBe("新しい\n");
    expect(read(dir.join("tsumugi.log.1")).length).toBe(big.length);
  });
});

describe("TestOpenFails", () => {
  test("OpenFails", () => {
    const dir = logDir();
    mkdirSync(dir.join("tsumugi.log").toString(), { recursive: true, mode: 0o700 });
    expect(() => logfile.open(dir)).toThrow("ログを開けません: ");
  });
});
