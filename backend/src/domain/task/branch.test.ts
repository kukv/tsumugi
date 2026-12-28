import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import { ConflictError, type DomainError, NotFoundError, ValidationError } from "../errors";
import {
  addPlanned,
  agentAt,
  mustBranch,
  mustCheckout,
  leadOf,
  leadTask,
  migrated,
  soloTask,
  withAgentBranch,
} from "./helpers.test";
import * as task from "./task";

// ブランチのほかは使わないので、ソロのタスクのブランチだけを差し替える。
function taskWithBranch(b: branch.Name | undefined): task.Task {
  return soloTask("github.com/kukv/stratus").with({ branch: b });
}

type ErrorClass = abstract new (...args: never[]) => DomainError;

describe("TestResolveBranch", () => {
  const fix = mustBranch("align-url");
  const other = mustBranch("other");
  const tests: [
    string,
    {
      decided: branch.Name | undefined;
      proposed: branch.Name | undefined;
      want: branch.Name | undefined;
      err?: ErrorClass;
      msg?: string;
    },
  ][] = [
    ["最初の名前に決まる", { decided: undefined, proposed: fix, want: fix }],
    ["決まっていれば省ける", { decided: fix, proposed: undefined, want: fix }],
    ["同じ名前はそのまま", { decided: fix, proposed: fix, want: fix }],
    [
      "決まっておらず、渡していない",
      {
        decided: undefined,
        proposed: undefined,
        want: undefined,
        err: ValidationError,
        msg: "入力が正しくありません: ブランチ名を決めて渡してください",
      },
    ],
    [
      "決まった名前と違う",
      {
        decided: fix,
        proposed: other,
        want: undefined,
        err: ConflictError,
        msg: "いまの状態ではできません: このタスクのブランチ名は align-url に決まっています",
      },
    ],
  ];
  for (const [name, tc] of tests) {
    test(name, () => {
      const tk = taskWithBranch(tc.decided);
      if (tc.err !== undefined) {
        expect(() => task.resolveBranch(tk, tc.proposed)).toThrow(tc.err);
        expect(() => task.resolveBranch(tk, tc.proposed)).toThrow(tc.msg ?? "");
        return;
      }
      expect(task.resolveBranch(tk, tc.proposed) as branch.Name | undefined).toEqual(tc.want);
    });
  }
});

describe("TestWithBranch", () => {
  test("WithBranch", () => {
    const fix = mustBranch("align-url");
    const other = mustBranch("other");
    const undecided = taskWithBranch(undefined);
    const decided = task.withBranch(undecided, fix);
    expect(decided.branch).toEqual(fix);
    expect(undecided.branch).toBeUndefined();
    expect(task.withBranch(decided, other).branch).toEqual(fix); // 決まった名前を上書きしない
  });
});

describe("TestRepoDirs", () => {
  test("RepoDirs", () => {
    // 昇格したタスクのように、エージェントとチェックアウトが同じ本体を指しても 1 回だけ返す
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    const p = task.planSpawn(tk, mustCheckout(tk, "warden-tf"), mustBranch("align-url"), false);
    tk = addPlanned(tk, p);
    const want = [tk.checkouts[1]?.repoDir, tk.checkouts[0]?.repoDir];
    expect(task.repoDirs(tk)).toEqual(want);
  });
});

// unbranchedSolo はエージェントにもタスクにもまだブランチが無いソロのタスクを返す。
function unbranchedSolo(): task.Task {
  const tk = soloTask("github.com/kukv/stratus");
  return tk.with({ agents: [withAgentBranch(agentAt(tk, 0), undefined)], branch: undefined });
}

describe("TestUnbranched", () => {
  const tk = migrated(unbranchedSolo());
  test("ブランチの無いエージェント", () => {
    const a = agentAt(tk, 0);
    expect(task.unbranched(tk, a.id)).toEqual(a);
  });

  const solo = soloTask("github.com/kukv/stratus");
  const has = solo.with({ agents: [withAgentBranch(agentAt(solo, 0), mustBranch("x"))] });
  const cases: [string, { tk: task.Task; id: agent.ID; err: ErrorClass; msg: string }][] = [
    [
      "リード",
      {
        tk,
        id: leadOf(tk).id,
        err: ConflictError,
        msg: "いまの状態ではできません: リードはブランチを作成できません",
      },
    ],
    [
      "もうブランチがある",
      {
        tk: has,
        id: agentAt(has, 0).id,
        err: ConflictError,
        msg: "いまの状態ではできません: もうブランチ x にいます。このまま作業してください",
      },
    ],
    ["このタスクにいないエージェント", { tk, id: agent.newID(), err: NotFoundError, msg: "" }],
  ];
  for (const [name, tc] of cases) {
    test(name, () => {
      expect(() => task.unbranched(tc.tk, tc.id)).toThrow(tc.err);
      expect(() => task.unbranched(tc.tk, tc.id)).toThrow(tc.msg);
    });
  }
});

describe("TestGiveBranch", () => {
  test("GiveBranch", () => {
    const tk = unbranchedSolo();
    const id = agentAt(tk, 0).id;
    const br = mustBranch("align-url");

    const got = task.giveBranch(tk, id, br);
    expect(got.branch).toEqual(br);
    expect(agentAt(got, 0).branch).toEqual(br);
    expect(agentAt(got, 0).id).toEqual(id);
    // 元のタスクは変わらない
    expect(tk.branch).toBeUndefined();
    expect(agentAt(tk, 0).branch).toBeUndefined();
    // もうブランチがある
    expect(() => task.giveBranch(got, id, mustBranch("other"))).toThrow(ConflictError);
  });
});
