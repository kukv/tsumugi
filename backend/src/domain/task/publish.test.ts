import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ConflictError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { mustBranch, mustName, newAgent, newWorkspace } from "./helpers.test";
import * as task from "./task";

const sha = "a".repeat(40);
const old = "b".repeat(40);

// リード 1 人と、aurora のエージェントと、だれも使っていない nimbus のチェックアウト(リードのブランチは lead-work)。
function newTask(): { t: task.Task; lead: agent.ID; a: agent.Agent } {
  const a = newAgent("aurora");
  const n = newAgent("nimbus");
  const lead = agent.newLead(agent.newID(), a.repoDir);
  const cs = [a, n].map((x) => ({
    name: x.name,
    repo: x.repo,
    repoDir: x.repoDir,
    worktree: x.worktree,
    base: x.base,
    branch: x === n ? mustBranch("lead-work") : undefined,
  }));
  const t = task.createWithLead(task.newID(), newWorkspace(), task.newName("t"), lead, cs).with({ agents: [a] });
  return { t, lead: lead.id, a };
}

const want = (over: Partial<Parameters<typeof task.pushTarget>[1]> = {}) => ({
  branch: undefined,
  tag: undefined,
  force: false,
  ...over,
});

const outgoing = (over: Partial<task.Outgoing> = {}): task.Outgoing => ({
  sha,
  remote: undefined,
  seen: undefined,
  defaultBranch: "main",
  unsigned: [],
  foreign: [],
  unsignedTag: false,
  stale: false,
  prePush: undefined,
  ...over,
});

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

const conflict = (message: string) => new ConflictError(message);

function first<T>(xs: readonly T[]): T {
  const [x] = xs;
  if (x === undefined) throw new Error("空");
  return x;
}

describe("postOf", () => {
  test("エージェントは担当の worktree、リードは名前で選んだ自分の worktree", () => {
    const { t, lead, a } = newTask();
    expect(task.postOf(t, a.id, undefined).worktree).toEqual(a.worktree);
    // エージェントが worktree の名前を渡しても、担当は変わらない
    expect(task.postOf(t, a.id, mustName("nimbus")).worktree).toEqual(a.worktree);
    expect(task.postOf(t, lead, mustName("nimbus")).branch).toEqual(mustBranch("lead-work"));
  });

  test("リードは、エージェントが使っている worktree からは送れない", () => {
    const { t, lead } = newTask();
    expect(thrown(() => task.postOf(t, lead, mustName("aurora")))).toEqual(
      conflict("aurora はエージェントが使っています。push はそのエージェントに頼んでください"),
    );
    expect(thrown(() => task.postOf(t, lead, undefined))).toEqual(
      new ValidationError("worktree の名前を渡してください"),
    );
  });
});

describe("pushTarget", () => {
  const { t, a } = newTask();
  const post = task.postOf(t, a.id, undefined);

  test("省けば担当のブランチ。ほかのブランチとタグも選べる", () => {
    expect(task.pushTarget(post, want({ force: true }), [t], [])).toEqual({
      kind: "branch",
      name: mustBranch("feature/login"),
      own: true,
    });
    expect(task.pushTarget(post, want({ branch: mustBranch("side") }), [t], [])).toMatchObject({ own: false });
    expect(task.pushTarget(post, want({ tag: mustBranch("v1") }), [t], [])).toMatchObject({ kind: "tag" });
  });

  test("デフォルトブランチ、担当でないブランチとタグへの force は断る", () => {
    expect(thrown(() => task.pushTarget(post, want({ branch: mustBranch("main") }), [t], []))).toEqual(
      conflict("デフォルトブランチ（main）には push できません。ブランチを送って PR を作ってください"),
    );
    expect(thrown(() => task.pushTarget(post, want({ branch: mustBranch("side"), force: true }), [t], []))).toEqual(
      conflict("force で送れるのは、担当のブランチだけです"),
    );
    expect(thrown(() => task.pushTarget(post, want({ tag: mustBranch("v1"), force: true }), [t], []))).toEqual(
      conflict("タグは force で送れません"),
    );
    expect(
      thrown(() => task.pushTarget(post, want({ tag: mustBranch("v1"), branch: mustBranch("side") }), [t], [])),
    ).toEqual(new ValidationError("branch と tag は、どちらか 1 つだけ渡してください"));
    expect(thrown(() => task.pushTarget({ ...post, branch: undefined }, want(), [t], []))).toEqual(
      conflict("まだブランチがありません。ws_branch でブランチを切ってください"),
    );
  });

  test("同じリポの、ほかのエージェントとリードのブランチは断る。別のリポの同じ名前は通す", () => {
    const other = newTask();
    const same = other.t.with({ agents: [other.a.with({ branch: mustBranch("side") })] });
    const refused = conflict("side は、ほかのエージェントかリードが使っているブランチなので送れません");
    const moved = { ...post, worktree: a.worktree.join("x"), repoDir: a.repoDir };
    expect(thrown(() => task.pushTarget(moved, want({ branch: mustBranch("side") }), [t, same], []))).toEqual(refused);
    const nimbus = { ...moved, repoDir: newAgent("nimbus").repoDir };
    expect(task.pushTarget(nimbus, want({ branch: mustBranch("side") }), [t, same], []).name).toEqual(
      mustBranch("side"),
    );
    expect(thrown(() => task.pushTarget(nimbus, want({ branch: mustBranch("lead-work") }), [t], []))).toBeInstanceOf(
      ConflictError,
    );
  });

  test("本体が違っても、origin が同じならほかの持ち場のブランチとみなす", () => {
    const other = newTask();
    const nimbus = first(other.t.checkouts.filter((c) => !c.repoDir.equals(a.repoDir)));
    const side = { ...nimbus, branch: mustBranch("side") };
    const ts = [t, other.t.with({ agents: [], checkouts: [side] })];
    expect(task.otherRepos(post, ts).map(String)).toEqual([nimbus.repoDir.toString()]);
    const go = (clones: readonly fspath.Abs[]) => () =>
      task.pushTarget(post, want({ branch: mustBranch("side") }), ts, clones);
    expect(go([])().name).toEqual(mustBranch("side"));
    expect(thrown(go([nimbus.repoDir]))).toBeInstanceOf(ConflictError);
  });
});

describe("approvePush", () => {
  const own: task.PushTarget = { kind: "branch", name: mustBranch("work"), own: true };
  const v1: task.PushTarget = { kind: "tag", name: mustBranch("v1") };
  const plain = { force: false, hooksPassed: false };
  const force = { force: true, hooksPassed: false };

  test("force は、最後に見た値のままで、手元にもあるときだけ、その値を返す", () => {
    const remote = { sha: old, known: true, merged: false };
    expect(task.approvePush(own, outgoing({ remote, seen: old }), force)).toBe(old);
    // origin にまだ無ければ、上書きしない
    expect(task.approvePush(own, outgoing(), force)).toBeUndefined();
    const refused = conflict(
      "origin のブランチが、最後に見たときから変わっています。ws_fetch で取得し、消えるコミットが無いかを確かめてから送ってください",
    );
    for (const out of [
      outgoing({ remote }),
      outgoing({ remote, seen: sha }),
      outgoing({ remote: { sha: old, known: false, merged: false }, seen: old }),
    ]) {
      expect(thrown(() => task.approvePush(own, out, force))).toEqual(refused);
    }
  });

  test("force でなければ、早送りになるときだけ、origin の今の値を返す", () => {
    const at = (merged: boolean) => outgoing({ remote: { sha: old, known: true, merged }, seen: old });
    expect(task.approvePush(own, at(true), plain)).toBe(old);
    expect(task.approvePush(own, outgoing(), plain)).toBeUndefined();
    const text = "origin の work に、送るものに入っていないコミットがあります。ws_fetch で取得して取り込んでください";
    expect(thrown(() => task.approvePush(own, at(false), plain))).toEqual(
      conflict(`${text}。rebase や amend のあとに送り直すときは、force に lease を渡してください`),
    );
    expect(thrown(() => task.approvePush({ ...own, own: false }, at(false), plain))).toEqual(conflict(text));
  });

  test("利用者の鍵の署名でないコミットは、理由を分けて断る", () => {
    expect((thrown(() => task.approvePush(own, outgoing({ foreign: [sha] }), plain)) as Error).message).toStartWith(
      "いまの状態ではできません: 利用者の鍵で正しく署名されていないコミットがあります。ほかの人や GitHub の画面で作ったコミットは、origin にあるもののほかは送れません（aaaaaaaaaaaa）。",
    );
  });

  test("origin のデフォルトブランチは断る", () => {
    expect(thrown(() => task.approvePush(own, outgoing({ defaultBranch: "work" }), plain))).toEqual(
      conflict("デフォルトブランチ（work）には push できません。ブランチを送って PR を作ってください"),
    );
  });

  test("署名の無いコミットは、直し方を添えて断る。手元が古ければ先に取得させる", () => {
    const unsigned = Array.from({ length: 6 }, (_, i) => String(i).repeat(40));
    expect(thrown(() => task.approvePush(own, outgoing({ unsigned }), plain))).toEqual(
      conflict(
        "署名の無いコミットがあります（000000000000、111111111111、222222222222、333333333333、444444444444 ほか 1 個）。次で署名を付け直してから送ってください。git rebase --exec 'git commit --amend --no-edit' 555555555555^",
      ),
    );
    expect(
      (thrown(() => task.approvePush(own, outgoing({ unsigned: [sha], stale: true }), plain)) as Error).message,
    ).toContain("先に ws_fetch で取得して");
  });

  test("署名の無いタグと、origin と違うタグは断る", () => {
    expect(thrown(() => task.approvePush(v1, outgoing({ unsignedTag: true }), plain))).toEqual(
      conflict("タグに、利用者の鍵の署名がありません。git tag -d で消し、git tag -s で付け直してください"),
    );
    expect(
      thrown(() => task.approvePush(v1, outgoing({ remote: { sha: old, known: true, merged: false } }), plain)),
    ).toEqual(conflict("タグ v1 は origin に別のものがあります。違う名前にしてください"));
    expect(task.approvePush(v1, outgoing({ remote: { sha, known: true, merged: true } }), plain)).toBe(sha);
  });

  test("pre-push があれば、中で通すまで断る", () => {
    expect(thrown(() => task.approvePush(own, outgoing({ prePush: "流すもの" }), plain))).toEqual(
      conflict(
        "このリポには pre-push フックがあります。worktree の一番上で次を流し、通ったら hooks に passed を渡して、もう一度送ってください: 流すもの",
      ),
    );
    expect(
      task.approvePush(own, outgoing({ prePush: "流すもの" }), { force: false, hooksPassed: true }),
    ).toBeUndefined();
  });
});
