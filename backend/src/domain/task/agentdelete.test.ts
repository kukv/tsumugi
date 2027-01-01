import { describe, expect, test } from "bun:test";
import { addPlanned, agentAt, leadOf, leadTask, mustBranch, mustCheckout, newAgent } from "./helpers.test";
import * as task from "./task";

const names = (as: readonly { name: { toString(): string } }[]) => as.map((a) => a.name.toString());

// a0〜a3 を、a2、a0、a3 の順に閉じたタスク。a1 は時刻の無いまま(前の版で)閉じた。
function closedTask(): task.Task {
  let tk = leadTask("github.com/kukv/aurora");
  for (let i = 0; i < 4; i++) tk = task.addAgent(tk, newAgent(`a${i}`));
  for (const [minute, i] of [2, 0, 3].entries()) {
    tk = task.closeAgent(tk, agentAt(tk, i).id, new Date(Date.UTC(2027, 0, 2, 0, minute)));
  }
  return tk.replaceAgent(agentAt(tk, 1).with({ closed: true }));
}

describe("overflowing", () => {
  test("新しい順に残し、はみ出したものを古い順に返す。時刻の無いものがいちばん古い", () => {
    const tk = closedTask();
    expect(names(task.overflowing(tk, 2))).toEqual(["a1", "a2"]);
    expect(names(task.overflowing(tk, 0))).toEqual(["a1", "a2", "a0", "a3"]);
    expect(task.overflowing(tk, 4)).toEqual([]);
  });

  test("閉じていないものは数えず、アーカイブしたタスクでは空", () => {
    const tk = closedTask();
    const reopened = task.reopenAgent(tk, agentAt(tk, 1).id);
    expect(names(task.overflowing(reopened, 2))).toEqual(["a2"]);
    expect(task.overflowing(tk.archive(), 0)).toEqual([]);
  });
});

describe("removeAgent", () => {
  const br = mustBranch("feature/x");

  test("使っていたチェックアウトも外し、足し直しても、消した名前とブランチの番号は使わない", () => {
    let tk = leadTask("github.com/kukv/aurora");
    const c = mustCheckout(tk, "aurora");
    tk = addPlanned(tk, task.planSpawn(tk, c, br, false));
    tk = addPlanned(tk, task.planSpawn(tk, c, br, false));
    for (const a of tk.agents) {
      tk = task.removeAgent(task.closeAgent(tk, a.id, new Date(0)), a.id);
    }
    expect([tk.agents, tk.checkouts]).toEqual([[], []]);

    const added = task.addCheckouts(tk, [c]);
    const p = task.planSpawn(added, c, br, false);
    expect([p.name.toString(), p.branch.toString(), p.newWorktree]).toEqual(["aurora-3", "feature/x-3", true]);
  });

  test("閉じていないものとリードは断る", () => {
    const tk = task.addAgent(leadTask("github.com/kukv/aurora"), newAgent("aurora"));
    const refused = "いまの状態ではできません: クローズしていないエージェントは削除できません";
    expect(() => task.removeAgent(tk, agentAt(tk, 0).id)).toThrow(refused);
    expect(() => task.removeAgent(tk, leadOf(tk).id)).toThrow(refused);
  });
});

test("isDisposable は、未 push のコミットだけなら真、ほかに失うものがあれば偽", () => {
  const a = newAgent("aurora");
  const of = (init: ConstructorParameters<typeof task.Dirtiness>[0], stray = 0) =>
    task.isDisposable({ agent: a, dirtiness: new task.Dirtiness(init), stray });
  expect(of({ unpushed: 3 })).toBe(true);
  expect(of({ uncommitted: ["a"] })).toBe(false);
  expect(of({ submodules: true })).toBe(false);
  expect(of({ unpushed: 3 }, 1)).toBe(false);
});
