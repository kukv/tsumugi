import { expect, spyOn, test } from "bun:test";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { abs, jsonPaths, open, setup, tempDir } from "./helpers.test";

setup();

test("保存が無ければオフで、保存した値を開き直しても読める", async () => {
  const dir = abs(tempDir());
  expect(await open(dir).remote().enabled()).toBe(false);
  await open(dir).remote().save(true);
  expect(await open(dir).remote().enabled()).toBe(true);
  await open(dir).remote().save(false);
  expect(await open(dir).remote().enabled()).toBe(false);
});

test.each(["{", `{"enabled":"yes"}`])("壊れた %s はログに残してオフにし、保存し直せる", async (text) => {
  const dir = abs(tempDir());
  writeFileSync(dir.join("remote.json").toString(), text, { mode: 0o600 });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await open(dir).remote().enabled()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
  await open(dir).remote().save(true);
  expect(await open(dir).remote().enabled()).toBe(true);
});

test.each(["legacy", "current"])("%s のデータでもオフで、オンにしても state.json は変わらない", async (name) => {
  const dir = tempDir();
  cpSync(path.join(import.meta.dir, "testdata", "compat", name), dir, { recursive: true });
  const state = path.join(dir, "state.json");
  const before = jsonPaths(readFileSync(state, "utf8"));
  writeFileSync(state, before);

  const store = open(abs(dir));
  expect(await store.remote().enabled()).toBe(false);
  await store.remote().save(true);
  expect(await store.remote().enabled()).toBe(true);
  expect(readFileSync(state, "utf8")).toBe(before);
});
