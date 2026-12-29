import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { DomainError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { nodeFileOps } from "./files";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

const file = (dir: fspath.Abs) => dir.join("remote.json").toString();

test("オンとオフを保存し、開き直しても読める。無ければオフ", async () => {
  const dir = abs(tempDir());
  expect(await open(dir).remote().load()).toBe(false);
  await open(dir).remote().save(true);
  expect(readFileSync(file(dir), "utf8")).toBe('{"enabled":true}');
  expect(await open(dir).remote().load()).toBe(true);
  await open(dir).remote().save(false);
  expect(await open(dir).remote().load()).toBe(false);
});

test.each(["{", "[]", '{"enabled":"yes"}'])(
  "壊れたファイル %s は理由を添えて投げ、次の保存で書き直す",
  async (text) => {
    const dir = abs(tempDir());
    writeFileSync(file(dir), text, { mode: 0o600 });
    const repo = open(dir).remote();
    const err = await repo.load().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainError);
    expect((err as Error).message).toStartWith("remote.json が壊れています: ");
    await repo.save(true);
    expect(await repo.load()).toBe(true);
  },
);

test.each(["writeFile", "rename"] as const)("%s に失敗したら投げ、前の値が残る", async (op) => {
  const dir = abs(tempDir());
  await open(dir).remote().save(true);
  const failing = open(dir, {
    ...nodeFileOps,
    [op]: async () => {
      throw new Error("disk full");
    },
  });
  const want = {
    writeFile: "remote.json を書けません: disk full",
    rename: "remote.json を置き換えられません: disk full",
  };
  await expect(failing.remote().save(false)).rejects.toThrow(new Error(want[op]));
  expect(await open(dir).remote().load()).toBe(true);
});
