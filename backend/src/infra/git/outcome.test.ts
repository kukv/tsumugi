import { describe, expect, test } from "bun:test";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { Git } from "./git";
import { commitFile, gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);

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

function changes(worktree: fspath.Abs): Promise<outcome.Changes> {
  return new Git().changes(worktree, name("fix"), name("main"));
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
