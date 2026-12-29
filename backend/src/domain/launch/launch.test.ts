import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ValidationError } from "../errors";
import * as repo from "../repo/repo";
import { isApproved, newCommand } from "./launch";

describe("newCommand", () => {
  const good: [string, string[]][] = [
    ["mise run dev", ["mise", "run", "dev"]],
    ["  bun   run  dev ", ["bun", "run", "dev"]],
    [`sh -c 'cd web && bun run dev'`, ["sh", "-c", "cd web && bun run dev"]],
    [`echo "it's" a"b c"d ''`, ["echo", "it's", "ab cd", ""]],
    [String.raw`C:\tools\app.exe --x`, [String.raw`C:\tools\app.exe`, "--x"]],
  ];
  for (const [raw, args] of good) {
    test(raw, () => expect(newCommand(raw).args).toEqual(args));
  }

  const shell =
    "コマンドはシェルを通さずに起動するので、&& や | などは使えません。要るときは sh -c '…' の形で渡してください";
  const bad: [string, string][] = [
    ["  ", "起動するコマンドが空です"],
    ["'' a", "起動するコマンドが空です"],
    ["bun 'run dev", "コマンドの引用符が閉じていません"],
    ["cd web && bun run dev", shell],
    ["bun run dev | cat", shell],
    ["bun run dev\nrm -rf x", "コマンドに、改行や目に見えない文字は使えません"],
    ["bun run \u202edev", "コマンドに、改行や目に見えない文字は使えません"],
  ];
  for (const [raw, message] of bad) {
    test(JSON.stringify(raw), () => {
      let err: unknown;
      try {
        newCommand(raw);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain(message);
    });
  }
});

describe("isApproved", () => {
  const of = (p: string, c: string) => ({ repo: repo.newPath(fspathtest.path(p)), command: newCommand(c) });
  const all = [of("/ghq/aurora", "mise run dev")];

  test("リポジトリとコマンドが両方同じときだけ、許可済みにする", () => {
    expect(isApproved(all, of("/ghq/aurora", "mise run dev"))).toBe(true);
    expect(isApproved(all, of("/ghq/nimbus", "mise run dev"))).toBe(false);
    expect(isApproved(all, of("/ghq/aurora", "mise run dev --x"))).toBe(false);
  });
});
