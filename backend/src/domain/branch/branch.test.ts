import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { quote, ValidationError } from "../errors";
import * as branch from "./branch";

const allowed = ["fix-login", "feature/login", "a.b", "日本語"];
const rejected = [
  "",
  "-x",
  "a..b",
  "a b",
  "a/",
  "/a",
  "a//b",
  "a.lock",
  ".a",
  "a/.b",
  "@",
  "a@{b",
  "a~b",
  "a.",
  "a\tb",
];

describe("TestBranchNewName", () => {
  for (const raw of allowed) {
    test(quote(raw), () => {
      expect(branch.newName(raw).toString()).toBe(raw);
    });
  }
  for (const raw of rejected) {
    test(quote(raw), () => {
      expect(() => branch.newName(raw)).toThrow(ValidationError);
    });
  }
});

const hasGit = Bun.which("git") !== null;

describe("TestBranchNewNameMatchesGit", () => {
  for (const raw of [...allowed, ...rejected]) {
    if (raw === "@") {
      // --branch は "@" を現在のブランチ(@{-0} 相当)に展開して成功するため比較できない。
      // "git branch @" は拒否するので、newName は拒否のままにする。
      continue;
    }
    test.skipIf(!hasGit)(quote(raw), () => {
      // 空の作業ディレクトリで流し、"@" が現在のブランチに展開されないようにする
      const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-branch-"));
      try {
        const gitOK = Bun.spawnSync(["git", "check-ref-format", "--branch", raw], { cwd: dir }).exitCode === 0;
        let ok = true;
        try {
          branch.newName(raw);
        } catch {
          ok = false;
        }
        expect(ok).toBe(gitOK);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("TestSuffixed", () => {
  test("Suffixed", () => {
    const base = branch.newName("feature/login");
    expect(base.suffixed(2).toString()).toBe("feature/login-2");
    expect(() => base.suffixed(1)).toThrow(ValidationError);
    expect(() => base.suffixed(1)).toThrow("入力が正しくありません: ブランチ名の番号 1 は 2 以上にしてください");
  });
});

describe("Review Focus", () => {
  test("絵文字と日本語を含むブランチ名が通る", () => {
    expect(branch.newName("🍣-修正").toString()).toBe("🍣-修正");
  });

  test("使えない理由の文が決めた文のまま", () => {
    expect(() => branch.newName("a..b")).toThrow(
      '入力が正しくありません: ブランチ名 "a..b" は使えません（「..」を含んでいます）',
    );
  });

  test("空の値は isZero で、newName で作った値は isZero でない", () => {
    expect(branch.zeroName.isZero()).toBe(true);
    expect(branch.newName("a").isZero()).toBe(false);
    expect(branch.newName("a").equals(branch.newName("a"))).toBe(true);
    expect(branch.newName("a").equals(branch.newName("b"))).toBe(false);
  });
});
