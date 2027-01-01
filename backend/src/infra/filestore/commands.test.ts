import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import * as command from "../../domain/command/command";
import { NotFoundError } from "../../domain/errors";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

describe("TestCommandsLastEmptyWhenMissing", () => {
  test("CommandsLastEmptyWhenMissing", async () => {
    expect(await open(abs(tempDir())).commands().last("claude")).toEqual([]);
  });
});

describe("TestCommandsSaveAndReload", () => {
  test("CommandsSaveAndReload", async () => {
    const dir = abs(tempDir());
    const want = [
      new command.Command({ name: "compact", description: "会話を要約する", argumentHint: "<指示>" }),
      new command.Command({ name: "superpowers:brainstorming", description: "案を出す", argumentHint: "" }),
    ];
    await open(dir).commands().saveLast("claude", want);
    expect(await open(dir).commands().last("claude")).toEqual(want);
  });
});

describe("TestCommandsBrokenFile", () => {
  test("CommandsBrokenFile", async () => {
    const dir = abs(tempDir());
    writeFileSync(dir.join("commands.json").toString(), "{", { mode: 0o600 });
    const err = await open(dir)
      .commands()
      .last("claude")
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    // 壊れたファイルは NotFoundError でないエラー
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toStartWith("commands.json が壊れています: ");
  });
});

test("AI ごとに分けて持ち、片方の保存でもう片方を変えない", async () => {
  const dir = abs(tempDir());
  const want = [new command.Command({ name: "review", description: "", argumentHint: "" })];
  await open(dir).commands().saveLast("openai", want);
  expect(await open(dir).commands().last("openai")).toEqual(want);
  expect(await open(dir).commands().last("claude")).toEqual([]);
});
