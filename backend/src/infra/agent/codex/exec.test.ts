import { afterEach, describe, expect, test } from "bun:test";
import * as fspath from "../../../domain/fspath/fspath";
import type { AgentGuard } from "../../../domain/guard/guard";
import { cleanup, gitT, noGit, tempDir, timeout } from "../helpers.test";
import { ExecChecks } from "./exec";

afterEach(cleanup);

// ふだんのシェルと同じガードを掛ける。個々の決まりは ../guard.test.ts が確かめる。
describe("ExecChecks.guard", () => {
  const reasons = { unapproved: "まだ spec が承認されていません", sibling: "ほかの worktree", secret: "tsumugi:" };
  test.skipIf(noGit)(
    "承認前のコミット、ほかの worktree、鍵の置き場所を断り、ほかは通す",
    async () => {
      const root = fspath.newAbs(tempDir());
      const worktree = root.join("task", "wt");
      await gitT(root.toString(), "init", "-q", "-b", "main", worktree.toString());
      const scope: AgentGuard = {
        kind: "agent",
        worktree,
        taskDir: root.join("task"),
        approved: async () => false,
        secrets: [root.join("remote")],
      };
      const checks = new ExecChecks(root);
      const guard = (command: string) => checks.guard(scope, command, worktree);
      expect(await guard("docker ps")).toBeUndefined();
      expect(await guard("git commit -m x")).toContain(reasons.unapproved);
      expect(await guard(`docker run -v ${root.join("task", "other").toString()}:/x a`)).toContain(reasons.sibling);
      expect(await guard(`docker run -v ${root.join("remote").toString()}:/x a`)).toContain(reasons.secret);
    },
    timeout,
  );
});
