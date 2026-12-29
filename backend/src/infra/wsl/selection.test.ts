import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Selection } from "./selection";

let dir: string;
let warn: Mock<typeof console.warn>;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-selection-"));
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

test("選んだ名前を残し、開き直しても読める。まだ無ければ空", async () => {
  const file = path.join(dir, "state", "wsl.json");
  expect(await new Selection(file).load()).toEqual([]);
  await new Selection(file).save(["Ubuntu", "Debian"]);
  expect(await new Selection(file).load()).toEqual(["Ubuntu", "Debian"]);
  expect(readdirSync(path.dirname(file))).toEqual(["wsl.json"]);
  expect(warn).not.toHaveBeenCalled();
});

test.each(["{", "null", "[]", '{"distros":[1]}'])("壊れていれば(%s)、ログに残して空", async (text) => {
  const file = path.join(dir, "wsl.json");
  writeFileSync(file, text);
  expect(await new Selection(file).load()).toEqual([]);
  expect(warn).toHaveBeenCalledTimes(1);
});
