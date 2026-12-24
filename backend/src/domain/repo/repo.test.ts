import { describe, expect, test } from "bun:test";
import path from "node:path";
import * as fspathtest from "../../fspathtest/fspathtest";
import { quote, ValidationError } from "../errors";
import * as repo from "./repo";

const mustAbs = fspathtest.abs;
const mustPath = (raw: string) => repo.newPath(fspathtest.path(raw));

describe("TestNewPath", () => {
  test("NewPath", () => {
    const p = mustPath("/src/x/../api");
    expect(p.name()).toBe("api");
    expect(p.parent()).toBe("src");
    expect(p.toString()).toBe(fspathtest.path("/src/api"));
    expect(p.dir().toString()).toBe(fspathtest.path("/src/api"));

    for (const raw of ["src/api", fspathtest.path("/src/my app"), fspathtest.path("/src/日本語"), ""]) {
      expect(() => repo.newPath(raw)).toThrow(ValidationError);
    }
    expect(() => repo.newPath("src/api")).toThrow(
      '入力が正しくありません: リポジトリは絶対パスで指定してください: "src/api"',
    );
    expect(() => repo.newPath(fspathtest.path("/src/my app"))).toThrow(
      `入力が正しくありません: リポジトリのフォルダ名に使えない文字があります: ${quote(fspathtest.path("/src/my app"))}`,
    );

    const q = repo.fromDir(mustAbs("/src/api"));
    expect(q.equals(p)).toBe(true);
  });
});

describe("TestPathEqualIgnoresCase", () => {
  test("PathEqualIgnoresCase", () => {
    expect(mustPath("/Src/API").equals(mustPath("/src/api"))).toBe(true);
    expect(mustPath("/src/api").equals(mustPath("/src/web"))).toBe(false);
  });
});

describe("TestLabel", () => {
  const sep = path.sep;
  const tests: [string, string][] = [
    ["/home/me/ghq/github.com/kukv/tsumugi", "ghq" + sep + "github.com" + sep + "kukv" + sep + "tsumugi"],
    ["/home/me/src/api", "src" + sep + "api"],
    ["/opt/x", fspathtest.path("/opt/x")],
    ["/home/me/src2/a", fspathtest.path("/home/me/src2/a")], // 前方一致だけで src に入れない
  ];
  for (const [raw, want] of tests) {
    test(quote(raw), () => {
      const roots = [mustAbs("/home/me/src"), mustAbs("/home/me/ghq")];
      expect(repo.label(mustPath(raw), roots)).toBe(want);
    });
  }
});

describe("TestJudge", () => {
  test("Judge", () => {
    const ok = repo.judge(mustAbs("/src/api"), true);
    expect(ok.problem).toBe(repo.problemNone);
    expect(repo.selectable(ok.problem)).toBe(true);
    expect(ok.path.toString()).toBe(fspathtest.path("/src/api"));
    expect(ok.dir.toString()).toBe(fspathtest.path("/src/api"));

    const noOrigin = repo.judge(mustAbs("/src/api"), false);
    expect(noOrigin.problem).toBe(repo.problemNoOrigin);
    expect(repo.selectable(noOrigin.problem)).toBe(false);
    expect(noOrigin.path.toString()).toBe(fspathtest.path("/src/api"));

    const bad = repo.judge(mustAbs("/src/my app"), true);
    expect(bad.problem).toBe(repo.problemBadName);
    expect(repo.selectable(bad.problem)).toBe(false);
    expect(bad.path.isZero()).toBe(true);
    expect(bad.dir.toString()).toBe(fspathtest.path("/src/my app"));

    expect(repo.message(repo.problemBadName)).toBe("フォルダ名に使えない文字があります");
    expect(repo.message(repo.problemNoOrigin)).toBe("origin がありません");
  });
});

// 名前が不正でパスを作れない候補も、フォルダから見出しを作る
describe("TestCandidateLabel", () => {
  test("CandidateLabel", () => {
    const roots = [mustAbs("/home/me/src")];
    const c = repo.judge(mustAbs("/home/me/src/bad name"), true);
    expect(c.label(roots)).toBe("src" + path.sep + "bad name");
  });
});
