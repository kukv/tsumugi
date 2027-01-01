import { describe, expect, test } from "bun:test";
import * as task from "../../domain/task/task";
import { branchedTask, caught, first, messageOf, newEnv } from "./helpers.test";

describe("closeAgent", () => {
  test("変更が残っていても、何も消さずにそのエージェントだけを止めて閉じる", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"] }));
    e.git.calls = [];

    expect(await e.svc.closeAgent(a.id, true)).toBe(true);
    expect(await e.tasks.find(tk.id)).toEqual(task.closeAgent(tk, a.id, new Date("2027-01-02T03:04:05.000Z")));
    expect(e.stopper.retired).toEqual([a.id]);
    expect(e.git.calls).toEqual([]);
    expect(e.dirs.removed).toEqual([]);
    expect(e.timeline.deleted).toEqual([]);
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
    // もう閉じていれば何もしない
    expect(await e.svc.closeAgent(a.id, false)).toBe(false);
    expect(e.stopper.retired).toEqual([a.id]);
  });

  test("リードからは、未コミットの変更があればファイル名を添えて断り、未 push だけなら閉じる", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go", "?? b.log"] }));
    expect(messageOf(await caught(e.svc.closeAgent(a.id, false)))).toBe(
      "いまの状態ではできません: 未コミットの変更があるエージェントはクローズできません（ M a.go、?? b.log）。コミットするか片付けさせてから、もう一度クローズしてください",
    );
    expect(e.stopper.retired).toEqual([]);
    e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ unpushed: 1 }));
    expect(await e.svc.closeAgent(a.id, false)).toBe(true);
  });

  test("作業中なら断り、busyToo なら止めて閉じる", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    e.stopper.busy.add(a.id.toString());

    expect(messageOf(await caught(e.svc.closeAgent(a.id, false)))).toBe(
      "いまの状態ではできません: 作業中か対応待ちのエージェントはクローズできません",
    );
    expect(await e.tasks.find(tk.id)).toEqual(tk);
    expect(await e.svc.closeAgent(a.id, true)).toBe(true);
    expect(e.stopper.retired).toEqual([a.id]);
  });

  test("保存に失敗したら、また送れるように戻す", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    const boom = new Error("boom");
    e.tasks.updateErr = boom;
    expect(await caught(e.svc.closeAgent(a.id, true))).toBe(boom);
    expect(e.stopper.reinstated).toEqual([a.id]);
  });
});

describe("reopenAgent", () => {
  test("閉じる前の形に戻して保存し、また送れるようにする", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    expect(await e.svc.reopenAgent(a.id)).toBe(false);
    await e.svc.closeAgent(a.id, false);

    expect(await e.svc.reopenAgent(a.id)).toBe(true);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
    expect(e.stopper.reinstated).toEqual([a.id]);
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
  });
});
