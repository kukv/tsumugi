import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { run } from "../proc/proc";
import { Git } from "./git";
import { commitFile, gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);
const hasSshKeygen = Bun.which("ssh-keygen") !== null;

// newClonedBranch は origin/main から切った fix にいる clone を作る。
async function newClonedBranch(): Promise<{ origin: fspath.Abs; clone: fspath.Abs }> {
  const r = await newOriginAndClone();
  await gitT(r.clone.toString(), "switch", "-c", "fix");
  return r;
}

// cloneOf は origin をもう 1 つ clone する(別の人の checkout に見立てる)。
async function cloneOf(origin: fspath.Abs): Promise<string> {
  const dir = path.join(tempDir(), "other");
  await gitT(origin.toString(), "clone", origin.toString(), dir);
  return dir;
}

// signCommits は使い捨ての SSH 鍵で、dir のコミットに署名するようにする。
async function signCommits(dir: string): Promise<void> {
  const tmp = tempDir();
  const key = path.join(tmp, "key");
  const r = await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "t@example.com", "-f", key]);
  if (r.code !== 0) throw new Error(`ssh-keygen: exit status ${r.code}\n${r.stdout}${r.stderr}`);
  const pub = readFileSync(`${key}.pub`, "utf8");
  const signers = path.join(tmp, "allowed_signers");
  writeFileSync(signers, `t@example.com ${pub}`, { mode: 0o600 });
  await gitT(dir, "config", "gpg.format", "ssh");
  await gitT(dir, "config", "user.signingkey", key);
  await gitT(dir, "config", "gpg.ssh.allowedSignersFile", signers);
  await gitT(dir, "config", "commit.gpgsign", "true");
}

function changes(worktree: fspath.Abs): Promise<outcome.Changes> {
  return new Git().changes(worktree, name("fix"), name("main"));
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e as Error,
  );
}

describe("TestChanges", () => {
  it(
    "Changes",
    async () => {
      const { clone } = await newClonedBranch();
      // 切った直後
      expect(await changes(clone)).toEqual(new outcome.Changes({}));

      await commitFile(clone.toString(), "a");
      // 単数形だけの「1 file changed, 1 insertion(+)」
      expect(await changes(clone)).toEqual(new outcome.Changes({ files: 1, added: 1, commits: 1 }));

      await commitFile(clone.toString(), "b");
      writeFileSync(path.join(clone.toString(), "c"), "c", { mode: 0o644 });
      // 2 つ目と未コミット
      expect(await changes(clone)).toEqual(new outcome.Changes({ files: 2, added: 2, commits: 2, uncommitted: 1 }));

      await gitT(clone.toString(), "rm", "README");
      await gitT(clone.toString(), "commit", "-m", "rm");
      // 削除
      expect(await changes(clone)).toEqual(
        new outcome.Changes({ files: 3, added: 2, deleted: 1, commits: 3, uncommitted: 1 }),
      );
    },
    timeout,
  );
});

// 60 秒ごとに調べるので、index を書き直すと(index.lock を取ると)エージェントの git add や commit とぶつかる。
describe("TestChangesDoesNotWriteIndex", () => {
  it(
    "ChangesDoesNotWriteIndex",
    async () => {
      const { clone } = await newClonedBranch();
      const index = path.join(clone.toString(), ".git", "index");
      const before = readFileSync(index);
      // 中身は同じまま更新時刻だけを変えると、普通の git status は index を書き直す
      const old = new Date(Date.now() - 60 * 60 * 1000);
      utimesSync(path.join(clone.toString(), "README"), old, old);

      expect(await changes(clone)).toEqual(new outcome.Changes({}));
      // index が書き直されていない
      expect(readFileSync(index).equals(before)).toBe(true);
    },
    timeout,
  );
});

describe("TestChangesIgnoresNewerBase", () => {
  it(
    "ChangesIgnoresNewerBase",
    async () => {
      const { origin, clone } = await newClonedBranch();
      await commitFile(clone.toString(), "a");
      const before = await changes(clone);

      const other = await cloneOf(origin);
      await commitFile(other, "newer");
      await gitT(other, "push", "origin", "main");
      await gitT(clone.toString(), "fetch", "origin");

      expect(await changes(clone)).toEqual(before);
    },
    timeout,
  );
});

describe("TestCommitSubjects", () => {
  // 署名を表示する設定でも、件名だけを返す
  async function setupSubjects(): Promise<{ clone: fspath.Abs; subjects: () => Promise<string[]> }> {
    const { clone } = await newClonedBranch();
    await gitT(clone.toString(), "config", "log.showSignature", "true");
    await commitFile(clone.toString(), "a");
    await commitFile(clone.toString(), "b");
    return { clone, subjects: () => new Git().commitSubjects(clone, name("fix"), name("main")) };
  }

  it(
    "CommitSubjects",
    async () => {
      const { subjects } = await setupSubjects();
      expect(await subjects()).toEqual(["a", "b"]);
    },
    timeout,
  );

  // Go の t.Run は親の続きで流れるので、親と同じところまで作ってから署名する
  test.skipIf(!hasGit || !hasSshKeygen)(
    "署名つき",
    async () => {
      const { clone, subjects } = await setupSubjects();
      expect(await subjects()).toEqual(["a", "b"]);
      await signCommits(clone.toString());
      await commitFile(clone.toString(), "c");
      expect(await subjects()).toEqual(["a", "b", "c"]);
    },
    timeout,
  );
});

describe("TestPush", () => {
  it(
    "Push",
    async () => {
      const { origin, clone } = await newClonedBranch();
      await commitFile(clone.toString(), "a");
      await gitT(clone.toString(), "tag", "fix", "main"); // 同名のタグがあってもブランチを送る
      for (let i = 0; i < 2; i++) {
        await new Git().push(clone, name("fix"));
      }
      expect(await gitT(origin.toString(), "rev-parse", "refs/heads/fix")).toBe(
        await gitT(clone.toString(), "rev-parse", "refs/heads/fix"),
      );
    },
    timeout,
  );
});

describe("TestPushRejected", () => {
  it(
    "PushRejected",
    async () => {
      const { origin, clone } = await newClonedBranch();
      await commitFile(clone.toString(), "mine");

      const other = await cloneOf(origin);
      await gitT(other, "switch", "-c", "fix");
      await commitFile(other, "theirs");
      await gitT(other, "push", "origin", "fix");
      const before = await gitT(origin.toString(), "rev-parse", "refs/heads/fix");

      const err = await rejection(new Git().push(clone, name("fix")));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toStartWith("いまの状態ではできません: push できませんでした: ");
      expect(err.message).toContain("rejected");
      // 流したコマンド、worktree の場所、git の使い方の助言は出さない
      for (const noise of ["git -C", clone.toString(), "hint:"]) {
        expect(err.message).not.toContain(noise);
      }
      // origin の fix が変わっていない
      expect(await gitT(origin.toString(), "rev-parse", "refs/heads/fix")).toBe(before);
    },
    timeout,
  );
});

describe("TestPushCanceled", () => {
  it(
    "PushCanceled",
    async () => {
      const { clone } = await newClonedBranch();
      const ac = new AbortController();
      ac.abort();
      const err = await rejection(new Git().push(clone, name("fix"), ac.signal));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err.cause as DOMException).name).toBe("AbortError");
      expect(err.message).toContain("push が時間切れか取り消しで止まりました");
      expect(err.message).not.toContain(clone.toString());
    },
    timeout,
  );
});

// pre-push フックの linter は、理由を標準出力にだけ書くことが多い。
describe("TestPushShowsEndOfHookOutput", () => {
  it(
    "PushShowsEndOfHookOutput",
    async () => {
      const { clone } = await newClonedBranch();
      await commitFile(clone.toString(), "a");
      const hook = '#!/bin/sh\nfor i in $(seq 1 30); do echo "lint $i."; done\nexit 1\n';
      writeFileSync(path.join(clone.toString(), ".git", "hooks", "pre-push"), hook, { mode: 0o755 });
      const logged = spyOn(console, "error").mockImplementation(() => {});
      try {
        const err = await rejection(new Git().push(clone, name("fix")));
        expect(err).toBeInstanceOf(ConflictError);
        const sep = "push できませんでした: ";
        const at = err.message.indexOf(sep);
        expect(at).toBeGreaterThanOrEqual(0);
        const reason = err.message.slice(at + sep.length);
        // 理由は 10 行
        expect(reason.split("\n").length).toBe(10);
        // フックの終わりの行と、git の失敗の行の両方が残る
        expect(reason).toStartWith("lint 22.\n");
        expect(reason).toContain("lint 30.");
        expect(reason).toContain("failed to push");
        // ログに全文がある
        const all = JSON.stringify(logged.mock.calls);
        expect(all).toContain("lint 1.");
        expect(all).toContain("lint 30.");
      } finally {
        logged.mockRestore();
      }
    },
    timeout,
  );
});

describe("TestPushSendsNoTags", () => {
  it(
    "PushSendsNoTags",
    async () => {
      const { origin, clone } = await newClonedBranch();
      await gitT(clone.toString(), "config", "push.followTags", "true");
      await commitFile(clone.toString(), "a");
      await gitT(clone.toString(), "tag", "-a", "-m", "手元のタグ", "local-tag");

      await new Git().push(clone, name("fix"));
      // タグは送られない
      expect(await gitT(origin.toString(), "tag", "--list")).toBe("");
    },
    timeout,
  );
});
