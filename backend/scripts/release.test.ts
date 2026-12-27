import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { nextVersion, release } from "./release";

// Windows の CI では git の起動が遅い
setDefaultTimeout(30_000);

const noon = new Date("2026-12-27T12:00:00+09:00");

describe("nextVersion", () => {
  test("その日の最初は 001", () => {
    expect(nextVersion(["v0.0.2", "v2026.12.26.005"], noon)).toBe("2026.12.27.001");
  });

  test("その日の最大の番号の次", () => {
    expect(nextVersion(["v2026.12.27.010", "v2026.12.27.002"], noon)).toBe("2026.12.27.011");
  });

  test("形の違うタグは数えない", () => {
    expect(nextVersion(["v2026.12.27", "v2026.12.27.5", "v2026.12.27.009-rc"], noon)).toBe("2026.12.27.001");
  });

  test("日付は日本時間で、月と日をゼロで埋める", () => {
    expect(nextVersion([], new Date("2027-01-04T15:00:00Z"))).toBe("2027.01.05.001");
  });

  test("999 の次は無い", () => {
    expect(() => nextVersion(["v2026.12.27.999"], noon)).toThrow(
      new Error("2026.12.27 の連番を使い切りました(999 まで)"),
    );
  });
});

describe("release", () => {
  const tag = "v2026.12.27.001";
  let root: string;
  let origin: string;
  let dir: string;
  let other: string;

  function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }

  function clone(name: string): string {
    const to = path.join(root, name);
    git(root, "clone", "-q", origin, to);
    git(to, "config", "user.name", "test");
    git(to, "config", "user.email", "test@example.com");
    git(to, "config", "commit.gpgsign", "false");
    git(to, "config", "tag.gpgsign", "false");
    return to;
  }

  function commit(cwd: string, message: string): void {
    git(cwd, "commit", "-q", "--allow-empty", "-m", message);
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "tsumugi-release-"));
    origin = path.join(root, "origin.git");
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    dir = clone("dir");
    git(dir, "checkout", "-q", "-B", "main");
    commit(dir, "first");
    git(dir, "push", "-q", "origin", "main");
    other = clone("other");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("origin/main の先頭に注釈付きのタグを打って push する", () => {
    git(dir, "checkout", "-q", "-b", "work");
    commit(dir, "work");
    commit(other, "second");
    git(other, "push", "-q", "origin", "main");

    expect(release(dir, noon, () => true)).toBe(true);

    expect(git(origin, "rev-parse", `${tag}^{commit}`)).toBe(git(origin, "rev-parse", "main"));
    expect(git(origin, "cat-file", "-t", tag)).toBe("tag");
  });

  test("origin のタグから番号を決める", () => {
    git(other, "tag", "-a", tag, "-m", tag);
    git(other, "push", "-q", "origin", tag);

    expect(release(dir, noon, () => true)).toBe(true);

    expect(git(origin, "tag", "--list")).toBe(`${tag}\nv2026.12.27.002`);
  });

  test("確認に版とコミットを出し、断られたら何も残さない", () => {
    let asked = "";
    const got = release(dir, noon, (message) => {
      asked = message;
      return false;
    });

    expect(got).toBe(false);
    expect(asked).toContain(tag);
    expect(asked).toContain(git(dir, "rev-parse", "--short", "HEAD"));
    expect(git(dir, "tag", "--list")).toBe("");
    expect(git(origin, "tag", "--list")).toBe("");
  });

  test("push に失敗したら手元のタグを消し、流し直せる", () => {
    git(dir, "remote", "set-url", "--push", "origin", path.join(root, "none.git"));
    expect(() => release(dir, noon, () => true)).toThrow();
    expect(git(dir, "tag", "--list")).toBe("");

    git(dir, "remote", "set-url", "--push", "origin", origin);
    expect(release(dir, noon, () => true)).toBe(true);
    expect(git(origin, "tag", "--list")).toBe(tag);
  });

  test("止めた流しのタグが手元に残っていても、origin/main の先頭に打ち直す", () => {
    git(dir, "tag", "-a", tag, "-m", tag);
    commit(other, "second");
    git(other, "push", "-q", "origin", "main");

    expect(release(dir, noon, () => true)).toBe(true);

    expect(git(origin, "rev-parse", `${tag}^{commit}`)).toBe(git(origin, "rev-parse", "main"));
  });
});
