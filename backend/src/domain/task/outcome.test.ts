import { describe, expect, test } from "bun:test";
import { ConflictError, NotFoundError } from "../errors";
import { addPlanned, agentAt, leadOf, leadTask, mustBranch, mustCheckout, mustName } from "./helpers.test";
import * as task from "./task";

const br = mustBranch("feature/x");

// リードが nimbus と harbor にブランチを切り、stratus は調べただけで、aurora はエージェントが使っているタスク。
function mixedTask(): task.Task {
  const tk = leadTask("kukv/aurora", "kukv/nimbus", "kukv/stratus", "kukv/harbor");
  return task.giveCheckoutBranch(
    task.giveCheckoutBranch(
      addPlanned(tk, task.planSpawn(tk, mustCheckout(tk, "aurora"), br, false)),
      mustName("harbor"),
      br,
    ),
    mustName("nimbus"),
    br,
  );
}

describe("TestBranchedWorktrees", () => {
  test("リードがブランチを切った worktree を足した順に、続けてエージェントの worktree を返す", () => {
    const tk = mixedTask();
    const lead = leadOf(tk);
    const got = task.branchedWorktrees(tk).map((w) => [w.name.toString(), w.owner.id]);
    expect(got).toEqual([
      ["nimbus", lead.id],
      ["harbor", lead.id],
      ["aurora", agentAt(tk, 0).id],
    ]);
  });
});

describe("TestBranchedWorktree", () => {
  test("リードの worktree は、チェックアウトの場所とブランチを返す", () => {
    const tk = mixedTask();
    const c = mustCheckout(tk, "nimbus");
    expect(task.branchedWorktree(tk, leadOf(tk).id, mustName("nimbus"))).toEqual({
      owner: leadOf(tk),
      name: c.name,
      repoDir: c.repoDir,
      worktree: c.worktree,
      branch: br,
      base: c.base,
    });
  });

  test("ブランチが無ければ断る", () => {
    const tk = mixedTask();
    const find = () => task.branchedWorktree(tk, leadOf(tk).id, mustName("stratus"));
    expect(find).toThrow(ConflictError);
    expect(find).toThrow("いまの状態ではできません: まだブランチがありません");
  });

  test("ほかのメンバーの worktree は見つからない", () => {
    const tk = mixedTask();
    const agents = () => task.branchedWorktree(tk, leadOf(tk).id, mustName("aurora"));
    expect(agents).toThrow(NotFoundError);
    expect(agents).toThrow("見つかりません: worktree aurora");
    expect(() => task.branchedWorktree(tk, agentAt(tk, 0).id, mustName("nimbus"))).toThrow(NotFoundError);
  });
});
