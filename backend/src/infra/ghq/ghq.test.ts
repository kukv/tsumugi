import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { Ghq } from "./ghq";

// Git for Windows は node の devNull(\\.\nul)を読めないので、Go の os.DevNull と同じ NUL を使う。
const nullFile = process.platform === "win32" ? "NUL" : devNull;

const saved = new Map<string, string | undefined>();
const temps: string[] = [];

function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("TestRoot", () => {
  test.skipIf(Bun.which("ghq") === null)("Root", async () => {
    setenv("GIT_CONFIG_GLOBAL", nullFile);
    setenv("GIT_CONFIG_SYSTEM", nullFile);
    setenv("GIT_CONFIG_NOSYSTEM", "1");
    const root = mkdtempSync(path.join(tmpdir(), "tsumugi-ghq-"));
    temps.push(root);
    setenv("GHQ_ROOT", root);
    const got = await new Ghq().root();
    expect(realpathSync(got.toString())).toBe(realpathSync(root));
  });
});
