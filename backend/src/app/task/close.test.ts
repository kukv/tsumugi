import { describe, expect, spyOn, test } from "bun:test";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import {
  abs,
  at,
  branchedTask,
  caught,
  createdTask,
  type Env,
  first,
  messageOf,
  newEnv,
  leadTask,
  leadOf,
  path,
  paths,
  spawn,
  unbranchedAgent,
} from "./helpers.test";

// stratus(誰も使っていないチェックアウト)でリードがブランチ fix-login を切ったあとのタスクを返す。
async function leadBranchedTask(e: Env): Promise<task.Task> {
  let tk = await leadTask(e);
  const c = task.findCheckout(tk, "stratus");
  const fixLogin = branch.newName("fix-login");
  await e.git.switchCreate(c.worktree, fixLogin);
  tk = task.giveCheckoutBranch(tk, c.name, fixLogin);
  await e.tasks.save(tk);
  e.git.calls = [];
  return tk;
}

describe("TestCloseNoRepos", () => {
  test("CloseNoRepos", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: [] };
    const tk = await createdTask(e);

    await e.svc.close(tk.id);
    expect(e.launches.stopped).toEqual([tk.id]);
    expect(e.git.methods()).toEqual([]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseBlocked", () => {
  test("CloseBlocked", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"] }));

    const err = await caught(e.svc.close(tk.id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 未コミットか未 push の変更がある worktree が 1 個あります（最初: tsumugi）",
    );
    expect(e.stopper.retired).toEqual([]);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestCloseClean", () => {
  test("CloseClean", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);

    await e.svc.close(tk.id);
    // 止めたあとにもう一度確かめてから消す
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree", "DeleteBranchIfMerged"]);
    // 閉じられると確かめたあとなので、サブモジュールがあっても消せるよう force で消す
    expect(at(e.git.calls, 2).force).toBe(true);
    const ids = tk.members().map((m) => m.id);
    // 閉じる途中に届いたメッセージでプロセスを起こさないよう、Stop でなく Retire で止める
    expect(e.stopper.retired).toEqual(ids);
    expect(e.stopper.stopped).toEqual([]);
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.timeline.deleted).toEqual(ids);
    expect(e.outbox.deleted).toEqual(ids);
    expect(e.contexts.deleted).toEqual(ids);
    expect(e.attachments.deleted).toEqual(ids);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("消したことの知らせ", () => {
  test.each(["close", "discard"] as const)("%s はタスクを消してから TaskChanged を 1 回出す", async (how) => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const published = e.pub.events().length;
    await e.svc[how](tk.id);
    expect(e.pub.events().slice(published)).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });
});

describe("TestCloseWithoutBranch", () => {
  test("CloseWithoutBranch", async () => {
    const e = newEnv();
    const tk = await unbranchedAgent(e);
    const wt = first(tk.agents).worktree.toString();

    // ブランチが無くても、未コミットか未 push があれば何も消さずに止める
    const cases: [string, task.Dirtiness][] = [
      ["未コミット", new task.Dirtiness({ uncommitted: [" M a.go"] })],
      ["未 push", new task.Dirtiness({ unpushed: 1 })],
    ];
    for (const [, dirt] of cases) {
      e.git.dirt.set(wt, dirt);
      expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
      expect(e.git.methods()).not.toContain("RemoveWorktree");
      expect(e.stopper.retired).toEqual([]);
      expect(e.dirs.removed).toEqual([]);
      expect(e.tasks.items.length).toBe(1);
    }

    e.git.dirt.delete(wt);
    e.git.calls = [];
    await e.svc.close(tk.id);
    // 消すブランチが無いので DeleteBranchIfMerged を呼ばない
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree"]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseAfterWorktreeRemoved", () => {
  test("CloseAfterWorktreeRemoved", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    // 利用者が worktree のディレクトリを手で消した
    e.dirs.drop(first(tk.agents).worktree);

    await e.svc.checkClose(tk.id);
    e.git.calls = [];
    await e.svc.close(tk.id);
    expect(e.git.methods()).toEqual(["BranchDirtiness", "BranchDirtiness", "PruneWorktrees", "DeleteBranchIfMerged"]);
    expect(e.tasks.items).toEqual([]);
    expect(e.timeline.deleted).toEqual(tk.members().map((m) => m.id));
  });
});

describe("TestCloseWithoutBranchAfterWorktreeRemoved", () => {
  test("CloseWithoutBranchAfterWorktreeRemoved", async () => {
    const e = newEnv();
    const tk = await unbranchedAgent(e);
    // ブランチを切る前に、利用者が worktree のディレクトリを手で消した
    e.dirs.drop(first(tk.agents).worktree);

    expect(await e.svc.checkClose(tk.id)).toEqual([]);
    e.git.calls = [];
    await e.svc.close(tk.id);
    // 数えるブランチも消すブランチも無いので、登録だけ prune で消す
    expect(e.git.methods()).toEqual(["PruneWorktrees"]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseAfterWorktreeRemovedKeepsUnpushed", () => {
  test("CloseAfterWorktreeRemovedKeepsUnpushed", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.dirs.drop(first(tk.agents).worktree);
    e.git.branchDirt.set("fix-login", new task.Dirtiness({ unpushed: 2 }));

    const blockers = await e.svc.checkClose(tk.id);
    expect(blockers.length).toBe(1);
    expect(first(blockers).dirtiness.unpushed).toBe(2);
    e.git.calls = [];
    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    expect(e.git.methods()).not.toContain("PruneWorktrees");
    expect(e.git.methods()).not.toContain("DeleteBranchIfMerged");
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("片づけの終わりのほうで失敗したとき", () => {
  const stopped = "いまの状態ではできません: 途中で停止しました。もう一度削除してください: boom";

  describe.each(["close", "discard"] as const)("%s", (how) => {
    test.each(["timeline", "outbox", "contexts", "attachments"] as const)(
      "%s を消せなければタスクを残し、もう一度呼べば全部消す",
      async (store) => {
        const e = newEnv();
        const tk = await branchedTask(e);
        const ids = tk.members().map((m) => m.id);
        const boom = new Error("boom");
        spyOn(e[store], "delete").mockRejectedValueOnce(boom);

        const err = await caught(e.svc[how](tk.id));
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as Error).cause).toBe(boom);
        expect(messageOf(err)).toBe(stopped);
        expect(e.tasks.items.length).toBe(1);
        expect(e.stopper.reinstated).toEqual([]);

        await e.svc[how](tk.id);
        expect(e.tasks.items).toEqual([]);
        expect(e[store].deleted).toEqual(ids);
        // 1 回目に消せたものは 2 回消してよいので、消し残しが無いことだけを見る
        for (const s of [e.timeline, e.outbox, e.contexts, e.attachments]) {
          for (const id of ids) expect(s.deleted).toContainEqual(id);
        }
      },
    );

    test("タスクを消せなければ、もう一度呼べば消す", async () => {
      const e = newEnv();
      const tk = await branchedTask(e);
      const boom = new Error("boom");
      spyOn(e.tasks, "delete").mockRejectedValueOnce(boom);

      const err = await caught(e.svc[how](tk.id));
      expect((err as Error).cause).toBe(boom);
      expect(messageOf(err)).toBe(stopped);
      expect(e.tasks.items.length).toBe(1);

      await e.svc[how](tk.id);
      expect(e.tasks.items).toEqual([]);
    });

    test("ブランチを消せなければ、メンバーの記録はまだ消さない", async () => {
      const e = newEnv();
      const tk = await branchedTask(e);
      const method = how === "close" ? "deleteBranchIfMerged" : "deleteBranch";
      spyOn(e.git, method).mockRejectedValueOnce(new Error("boom"));

      expect(messageOf(await caught(e.svc[how](tk.id)))).toBe(stopped);
      for (const s of [e.timeline, e.outbox, e.contexts, e.attachments]) expect(s.deleted).toEqual([]);
      expect(e.tasks.items.length).toBe(1);
    });
  });
});

describe("TestCloseRetryAfterPartialFailure", () => {
  test("CloseRetryAfterPartialFailure", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const boom = new Error("remove failed");
    e.dirs.err = boom; // worktree を消したあと、タスクのディレクトリを消すところで失敗する

    const err = await caught(e.svc.close(tk.id));
    // 引退させたまま途中で止まったので、もう一度閉じるよう利用者に伝える(画面に理由が出るよう ConflictError で包む)
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).cause).toBe(boom);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 途中で停止しました。もう一度削除してください: remove failed",
    );
    // worktree だけ消えてタスクは残る
    expect(e.dirs.has(first(tk.agents).worktree)).toBe(false);
    expect(e.tasks.items.length).toBe(1);

    e.dirs.err = undefined;
    e.git.calls = [];
    await e.svc.close(tk.id);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseDirtiedWhileStopping", () => {
  test("CloseDirtiedWhileStopping", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    // 止まる直前にエージェントがファイルを書いた
    e.stopper.onStop = () => {
      e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: ["?? late.txt"] }));
    };

    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    // 書いたばかりのファイルごと消さない
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
    // 閉じるのをやめたので、また送れるよう戻す
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
  });
});

describe("TestCloseRetiresBeforeStopping", () => {
  test("CloseRetiresBeforeStopping", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const members = [leadOf(tk).id, a.id];
    // 止まる直前にエージェントがファイルを書いた
    e.stopper.onStop = () => {
      e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: ["?? late.txt"] }));
    };

    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    // リードも含めて全員を Retire し、閉じるのをやめたので全員を戻す
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual(members);
    expect(e.stopper.stopped).toEqual([]);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestCloseWithLead", () => {
  test("CloseWithLead", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const members = [leadOf(tk).id, a.id];

    await e.svc.close(tk.id);
    // 調べて消すのはエージェントの worktree と、使っていないチェックアウト(stratus)
    expect(e.git.methods()).toEqual([
      "Dirtiness",
      "Dirtiness",
      "Dirtiness",
      "Dirtiness",
      "RemoveWorktree",
      "RemoveWorktree",
      "DeleteBranchIfMerged",
    ]);
    const rm = e.git.called("RemoveWorktree");
    expect(paths(rm)).toEqual([a.worktree, abs("/ws/alpha/tasks/fix-login/stratus")]);
    expect(at(rm, 1).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(at(rm, 1).force).toBe(true);
    // ブランチを消すのはエージェントの分だけ
    const del = first(e.git.called("DeleteBranchIfMerged"));
    expect(del.repoDir).toEqual(a.repoDir);
    expect(del.branch).toEqual(a.branch);
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.timeline.deleted).toEqual(members);
    expect(e.outbox.deleted).toEqual(members);
    expect(e.contexts.deleted).toEqual(members);
    expect(e.attachments.deleted).toEqual(members);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseWithLeadIdleCheckoutRemoved", () => {
  test("CloseWithLeadIdleCheckoutRemoved", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    // 誰も使っていないチェックアウトのディレクトリを利用者が手で消した
    e.dirs.drop(abs("/ws/alpha/tasks/fix-login/stratus"));

    await e.svc.close(tk.id);
    // detached なのでブランチのコミットを数えず、登録だけ prune で消す
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree", "PruneWorktrees"]);
    expect(first(e.git.called("PruneWorktrees")).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseLeadBranchUnpushed", () => {
  test("CloseLeadBranchUnpushed", async () => {
    const e = newEnv();
    const tk = await leadBranchedTask(e);
    const c = task.findCheckout(tk, "stratus");
    e.dirs.drop(c.worktree);
    e.git.branchDirt.set("fix-login", new task.Dirtiness({ unpushed: 2 }));

    const blockers = await e.svc.checkClose(tk.id);
    expect(blockers.map((b) => [b.name, b.dirtiness.unpushed])).toEqual([[c.name, 2]]);
  });
});

describe("TestCloseLeadBranchDeletes", () => {
  test("CloseLeadBranchDeletes", async () => {
    const e = newEnv();
    const tk = await leadBranchedTask(e);
    const c = task.findCheckout(tk, "stratus");

    await e.svc.close(tk.id);
    const del = e.git.called("DeleteBranchIfMerged");
    expect(del.map((d) => [d.repoDir, d.branch])).toEqual([[c.repoDir, c.branch]]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseRetireFailureReinstatesAll", () => {
  test("CloseRetireFailureReinstatesAll", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const boom = new Error("stop failed");
    e.stopper.retireErrs.set(a.id.toString(), boom);
    const members = [leadOf(tk).id, a.id];

    expect(await caught(e.svc.close(tk.id))).toBe(boom);
    // 止められなかったので閉じるのをやめ、先に Retire したリードも含めて全員を戻す
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual(members);
    // 止めたあとの確認にも進まない
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness"]);
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestArchive", () => {
  test("変更が残っていても、何も消さずに全員を止めてアーカイブにする", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"], unpushed: 2 }));
    e.git.calls = [];

    await e.svc.archive(tk.id);
    expect(e.launches.stopped).toEqual([tk.id]);
    expect((await e.tasks.find(tk.id)).archived).toBe(true);
    expect(e.stopper.retired).toEqual(tk.members().map((m) => m.id));
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.git.calls).toEqual([]);
    expect(e.dirs.removed).toEqual([]);
    expect(e.timeline.deleted).toEqual([]);
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
  });

  test("停止か保存に失敗したら、アーカイブにせず全員を戻す", async () => {
    const boom = new Error("boom");
    const cases: ((e: Env, tk: task.Task) => void)[] = [
      (e, tk) => e.stopper.retireErrs.set(first(tk.agents).id.toString(), boom),
      (e) => {
        e.tasks.updateErr = boom;
      },
    ];
    for (const breakIt of cases) {
      const e = newEnv();
      const tk = await branchedTask(e);
      breakIt(e, tk);
      expect(await caught(e.svc.archive(tk.id))).toBe(boom);
      expect((await e.tasks.find(tk.id)).archived).toBe(false);
      expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    }
  });

  test("戻すと、また送れるようにして保存する", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.svc.archive(tk.id);

    await e.svc.restore(tk.id);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
  });

  test("アーカイブしたまま閉じられる", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.svc.archive(tk.id);
    await e.svc.close(tk.id);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestDiscard", () => {
  test("変更が残っていても、ローカルブランチごと消す", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"], unpushed: 2 }));

    await e.svc.discard(tk.id);
    // 変更の有無は調べない
    expect(e.git.methods()).toEqual(["RemoveWorktree", "DeleteBranch"]);
    expect(at(e.git.calls, 0).force).toBe(true);
    expect(e.git.hasBranch(a.repoDir, branch.newName("fix-login"))).toBe(false);
    const ids = tk.members().map((m) => m.id);
    expect(e.stopper.retired).toEqual(ids);
    expect(e.timeline.deleted).toEqual(ids);
    expect(e.attachments.deleted).toEqual(ids);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });

  test("元のブランチと同じ名前のブランチは消さない", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.tasks.save(tk.with({ agents: tk.agents.map((a) => a.with({ base: a.branch })) }));

    await e.svc.discard(tk.id);
    expect(e.git.methods()).toEqual(["RemoveWorktree"]);
  });

  test("止められなければ、何も消さずに全員を戻す", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const boom = new Error("stop failed");
    e.stopper.retireErrs.set(first(tk.agents).id.toString(), boom);

    expect(await caught(e.svc.discard(tk.id))).toBe(boom);
    expect(e.git.calls).toEqual([]);
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("閉じるときの、設定の写しの片づけ", () => {
  async function twoAgents(e: Env) {
    const tk = await leadTask(e);
    await spawn(e, tk.id, "aurora");
    await spawn(e, tk.id, "stratus");
    return e.tasks.find(tk.id);
  }

  test.each(["close", "discard"] as const)("%s はエージェント全員の分を、閉じた分も含めて消す", async (how) => {
    const e = newEnv();
    const tk = await twoAgents(e);
    await e.svc.closeAgent(first(tk.agents).id, true);

    await e.svc[how](tk.id);
    expect(e.configRoots.removed).toEqual(tk.agents.map((a) => a.id));
  });

  test("消せなければタスクを残し、もう一度閉じれば残りを消せる", async () => {
    const e = newEnv();
    const tk = await twoAgents(e);
    spyOn(e.configRoots, "remove").mockRejectedValueOnce(new Error("boom"));

    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    expect(e.tasks.items.length).toBe(1);
    // ブランチより先に消すので、失敗したらブランチは残る
    expect(e.git.methods()).not.toContain("DeleteBranchIfMerged");

    await e.svc.close(tk.id);
    expect(e.tasks.items).toEqual([]);
    expect(e.configRoots.removed).toEqual(tk.agents.map((a) => a.id));
  });

  test("アーカイブとエージェントのクローズでは消さない", async () => {
    const e = newEnv();
    const tk = await twoAgents(e);
    await e.svc.closeAgent(first(tk.agents).id, true);
    await e.svc.archive(tk.id);
    expect(e.configRoots.removed).toEqual([]);
  });
});
