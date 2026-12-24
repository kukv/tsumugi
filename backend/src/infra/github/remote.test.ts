import { describe, expect, test } from "bun:test";
import { devNull } from "node:os";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { run } from "../proc/proc";
import { GitHub } from "./github";
import { hasGit, rejection, setenv, setup, tempDir, timeout } from "./helpers.test";

// Git for Windows は node の devNull(\\.\nul)を読めないので、Go の os.DevNull と同じ NUL を使う。
const nullFile = process.platform === "win32" ? "NUL" : devNull;

setup();

const it = test.skipIf(!hasGit);

async function gitT(dir: string, ...args: string[]): Promise<void> {
  const { code, stdout, stderr } = await run("git", ["-C", dir, ...args]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: exit status ${code}\n${stdout}${stderr}`);
}

// repoWithOrigin は origin を url にした本体を作る。url が空なら origin を足さない。
async function repoWithOrigin(url: string): Promise<fspath.Abs> {
  setenv("GIT_CONFIG_GLOBAL", nullFile);
  setenv("GIT_CONFIG_NOSYSTEM", "1");
  const dir = tempDir();
  await gitT(dir, "init", "-q");
  if (url !== "") await gitT(dir, "remote", "add", "origin", url);
  return fspath.newAbs(dir);
}

// ghAnswers は gh の代わりに err を投げ(undefined なら空の出力を返し)、渡った引数を args に残す。
function ghAnswers(err: Error | undefined, args: { value?: readonly string[] }): GitHub {
  return new GitHub(async (a) => {
    args.value = a;
    if (err !== undefined) throw err;
    return "";
  });
}

// ghFailed は本物の run が gh の失敗を包むのと同じ形のエラー。
function ghFailed(reason: string): Error {
  return new ConflictError(`GitHub とやり取りできませんでした: ${reason}`);
}

// github.com は、gh にログインしていなくても「GitHub ではない」にしない。
describe("TestRemoteGitHubComNeverNotHosted", () => {
  for (const url of [
    "https://github.com/kukv/tsumugi.git",
    "git@github.com:kukv/tsumugi.git",
    "https://GitHub.com/kukv/tsumugi",
    "ssh://git@ssh.github.com:443/kukv/tsumugi.git",
  ]) {
    it(
      url,
      async () => {
        const args: { value?: readonly string[] } = {};
        const r = await ghAnswers(ghFailed("You are not logged into any GitHub hosts."), args).remote(
          await repoWithOrigin(url),
        );
        expect(r.isGitHub()).toBe(true);
        expect(r.slug()).toBe("github.com/kukv/tsumugi");
        expect(args.value).toBeUndefined();
      },
      timeout,
    );
  }
});

describe("TestRemoteAsksGhForOtherHosts", () => {
  const url = "ssh://git@ghe.example.com/team/api";
  it(
    "ログインしている",
    async () => {
      const args: { value?: readonly string[] } = {};
      const r = await ghAnswers(undefined, args).remote(await repoWithOrigin(url));
      expect(r.isGitHub()).toBe(true);
      expect(r.slug()).toBe("ghe.example.com/team/api");
      expect(args.value).toEqual(["auth", "status", "--hostname", "ghe.example.com"]);
    },
    timeout,
  );
  it(
    "ログインしていない",
    async () => {
      const r = await ghAnswers(ghFailed("You are not logged in to gitlab.com"), {}).remote(await repoWithOrigin(url));
      expect(r.isGitHub()).toBe(false);
    },
    timeout,
  );
  it(
    "gh が無い",
    async () => {
      const e = await rejection(
        ghAnswers(ghFailed(`exec: "gh": executable file not found in $PATH`), {}).remote(await repoWithOrigin(url)),
      );
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("executable file not found");
    },
    timeout,
  );
});

describe("TestRemoteWithoutOrigin", () => {
  it(
    "RemoteWithoutOrigin",
    async () => {
      const e = await rejection(ghAnswers(undefined, {}).remote(await repoWithOrigin("")));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("origin がありません");
    },
    timeout,
  );
});

// url.<base>.insteadOf で書き換えた先で判定する。
describe("TestRemoteFollowsInsteadOf", () => {
  it(
    "RemoteFollowsInsteadOf",
    async () => {
      const dir = await repoWithOrigin("gh:kukv/tsumugi.git");
      await gitT(dir.toString(), "config", "url.https://github.com/.insteadOf", "gh:");
      const args: { value?: readonly string[] } = {};
      const r = await ghAnswers(undefined, args).remote(dir);
      expect(r.isGitHub()).toBe(true);
      expect(r.slug()).toBe("github.com/kukv/tsumugi");
      expect(args.value).toBeUndefined();
    },
    timeout,
  );
});

// ローカルのパスなど、形の分からない origin は GitHub ではない。gh にも聞かない。
describe("TestRemoteUnknownOriginIsNotGitHub", () => {
  for (const url of ["/srv/git/api.git", "../sibling"]) {
    it(
      url,
      async () => {
        const args: { value?: readonly string[] } = {};
        const r = await ghAnswers(undefined, args).remote(await repoWithOrigin(url));
        expect(r.isGitHub()).toBe(false);
        expect(args.value).toBeUndefined();
      },
      timeout,
    );
  }
});

// リポジトリでない場所では「origin がありません」にせず、git の理由を残す。
describe("TestRemoteNotARepo", () => {
  it(
    "RemoteNotARepo",
    async () => {
      await repoWithOrigin(""); // 利用者の設定を切り離す
      const dir = fspath.newAbs(tempDir());
      const e = await rejection(ghAnswers(undefined, {}).remote(dir));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).not.toContain("origin がありません");
    },
    timeout,
  );
});
