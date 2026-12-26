import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ConflictError, NotFoundError, quote, ValidationError } from "../errors";
import {
  addPlanned,
  checkoutNames,
  mustAbs,
  mustBranch,
  mustCheckout,
  mustName,
  mustPlanAdded,
  orchestratedTask,
  pick,
  soloTask,
} from "./helpers.test";
import * as task from "./task";

describe("TestPlanCheckoutsNameCollision", () => {
  test("PlanCheckoutsNameCollision", () => {
    const cs = task.planCheckouts(mustAbs("/ws/a/tasks/x"), [
      pick("github.com/acme/stratus"),
      pick("github.com/kukv/stratus"),
      pick("github.com/kukv/tsumugi"),
    ]);
    const want = ["acme-stratus", "kukv-stratus", "tsumugi"];
    expect(cs).toHaveLength(want.length);
    cs.forEach((c, i) => {
      expect(c.name.toString()).toBe(want[i] ?? "");
      expect(c.worktree.toString()).toBe(fspathtest.path("/ws/a/tasks/x/" + want[i]));
    });
    expect(cs[2]?.repo.toString()).toBe(fspathtest.path("/ghq/github.com/kukv/tsumugi"));
    expect(cs[2]?.repoDir.toString()).toBe(fspathtest.path("/ghq/github.com/kukv/tsumugi"));
    expect(cs[2]?.base.toString()).toBe("main");
  });
});

describe("TestPlanCheckoutsRejects", () => {
  test("PlanCheckoutsRejects", () => {
    const dir = mustAbs("/ws/a/tasks/x");
    // 同じリポを 2 回
    const twice = () => task.planCheckouts(dir, [pick("github.com/kukv/a"), pick("github.com/kukv/a")]);
    expect(twice).toThrow(ValidationError);
    expect(twice).toThrow(
      `入力が正しくありません: 同じリポジトリを 2 回選んでいます: ${fspathtest.path("/ghq/github.com/kukv/a")}`,
    );

    // リードの宛先の名前(古い orchestrator を含む)のリポは、<親フォルダ名>-<name> にする
    for (const n of ["lead", "orchestrator"]) {
      const cs = task.planCheckouts(dir, [pick(`github.com/kukv/${n}`), pick("github.com/kukv/tsumugi")]);
      expect(checkoutNames(cs)).toEqual([`kukv-${n}`, "tsumugi"]);
    }

    // <親フォルダ名>-<name> にしてもぶつかるもの(ホストだけ違う)は、同じ名前を作らずに断る
    const hosts = () => task.planCheckouts(dir, [pick("github.com/kukv/x"), pick("gitlab.com/kukv/x")]);
    expect(hosts).toThrow(ValidationError);
    expect(hosts).toThrow("入力が正しくありません: リポジトリの置き場所の名前 kukv-x がぶつかります");
    // <親フォルダ名>-<name> が、別のリポの名前とぶつかる
    expect(() =>
      task.planCheckouts(dir, [pick("github.com/a/x"), pick("github.com/b/x"), pick("github.com/c/a-x")]),
    ).toThrow(ValidationError);
  });
});

describe("TestPlanCheckoutsUsesParentOnClash", () => {
  test("PlanCheckoutsUsesParentOnClash", () => {
    const taskDir = mustAbs("/ws/a/tasks/x");
    const cs = task.planCheckouts(taskDir, [pick("/a/api"), pick("/b/api")]);
    const want = ["a-api", "b-api"];
    cs.forEach((c, i) => {
      expect(c.name.toString()).toBe(want[i] ?? "");
      expect(c.worktree).toEqual(taskDir.join(want[i] ?? ""));
    });
  });
});

describe("TestPlanCheckoutsRejectsSameRepoIgnoringCase", () => {
  test("PlanCheckoutsRejectsSameRepoIgnoringCase", () => {
    const f = () => task.planCheckouts(mustAbs("/ws/a/tasks/x"), [pick("/src/API"), pick("/src/api")]);
    expect(f).toThrow(ValidationError);
    expect(f).toThrow("同じリポジトリを 2 回");
  });
});

describe("TestPlanCheckoutsIgnoresCase", () => {
  test("PlanCheckoutsIgnoresCase", () => {
    // macOS のファイルシステムは大文字と小文字を区別しないので、Foo と foo は同じディレクトリになる
    const cs = task.planCheckouts(mustAbs("/ws/a/tasks/x"), [
      pick("github.com/a/Foo"),
      pick("github.com/b/foo"),
      pick("github.com/kukv/Orchestrator"),
    ]);
    const want = ["a-Foo", "b-foo", "kukv-Orchestrator"];
    cs.forEach((c, i) => {
      expect(c.name.toString()).toBe(want[i] ?? "");
      expect(c.worktree.toString()).toBe(fspathtest.path("/ws/a/tasks/x/" + want[i]));
    });
    // <親フォルダ名>-<name> にしても大文字と小文字だけが違う
    expect(() =>
      task.planCheckouts(mustAbs("/ws/a/tasks/x"), [pick("github.com/kukv/x"), pick("gitlab.com/Kukv/X")]),
    ).toThrow(ValidationError);
  });
});

describe("TestFindCheckout", () => {
  const tk = orchestratedTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
  // 名前とパスは大文字と小文字が違っても、パスは末尾の / が違っても同じリポとして引く
  for (const ref of [
    "warden-tf",
    "WARDEN-TF",
    "Warden-Tf",
    fspathtest.path("/ghq/github.com/kukv/warden-tf"),
    fspathtest.path("/GHQ/github.com/kukv/Warden-tf"),
    fspathtest.path("/ghq/github.com/kukv/warden-tf/"),
  ]) {
    test(quote(ref), () => {
      expect(tk.findCheckout(ref).name.toString()).toBe("warden-tf");
    });
  }
  test(quote("nope"), () => {
    expect(() => tk.findCheckout("nope")).toThrow(NotFoundError);
    expect(() => tk.findCheckout("nope")).toThrow("見つかりません: このタスクのリポではありません: nope");
  });
});

describe("TestPlanAddedKeepsExistingName", () => {
  test("PlanAddedKeepsExistingName", () => {
    const solo = soloTask("github.com/kukv/stratus");
    const cs = solo.planAdded([pick("github.com/acme/stratus"), pick("github.com/kukv/tsumugi")]);
    expect(checkoutNames(cs)).toEqual(["acme-stratus", "tsumugi"]);
    expect(cs[0]?.worktree.toString()).toBe(solo.dir.join("acme-stratus").toString());
    expect(cs[1]?.worktree.toString()).toBe(solo.dir.join("tsumugi").toString());
  });
});

describe("TestPlanAddedBothCollide", () => {
  test("PlanAddedBothCollide", () => {
    const solo = soloTask("github.com/kukv/stratus");
    const cs = mustPlanAdded(solo, "github.com/a/foo", "github.com/b/foo");
    expect(checkoutNames(cs)).toEqual(["a-foo", "b-foo"]);
  });
});

describe("TestPlanAddedRejects", () => {
  const solo = soloTask("github.com/kukv/stratus");
  const tests: [string, string[]][] = [
    ["今あるリポ", ["github.com/kukv/stratus"]],
    ["同じリポを 2 回", ["github.com/kukv/tsumugi", "github.com/kukv/tsumugi"]],
    // foo がぶつかり、<親フォルダ名>-<name> にしても大文字と小文字を区別せず同じになる
    ["足すリポ同士で <親フォルダ名>-<name> も同じ", ["github.com/X/foo", "gitlab.com/x/foo"]],
  ];
  for (const [name, repos] of tests) {
    test(name, () => {
      expect(() => solo.planAdded(repos.map(pick))).toThrow(ValidationError);
      if (name === "今あるリポ") {
        expect(() => solo.planAdded(repos.map(pick))).toThrow(
          `入力が正しくありません: このタスクにもうあるリポジトリです: ${fspathtest.path("/ghq/github.com/kukv/stratus")}`,
        );
      }
    });
  }
});

describe("TestPlanAddedIgnoresCaseAndOrchestrator", () => {
  test("PlanAddedIgnoresCaseAndOrchestrator", () => {
    const solo = soloTask("github.com/kukv/stratus");
    const cs = mustPlanAdded(solo, "github.com/x/Stratus", "github.com/y/Lead");
    expect(checkoutNames(cs)).toEqual(["x-Stratus", "y-Lead"]);
  });
});

describe("TestAddCheckouts", () => {
  test("末尾に足し、元の Task は変えない", () => {
    const tk = orchestratedTask("github.com/kukv/aurora");
    const [c] = mustPlanAdded(tk, "github.com/kukv/stratus");
    if (c === undefined) throw new Error("空");

    const got = tk.addCheckouts([c]);
    expect(checkoutNames(got.checkouts)).toEqual(["aurora", "stratus"]);
    expect(got.checkouts[1]).toEqual(c);
    expect(checkoutNames(tk.checkouts)).toEqual(["aurora"]);
  });

  test("ソロには足せない", () => {
    const tk = soloTask("github.com/kukv/aurora");
    const add = () => tk.addCheckouts(mustPlanAdded(tk, "github.com/kukv/stratus"));
    expect(add).toThrow(ConflictError);
    expect(add).toThrow("いまの状態ではできません: ソロのタスクにはリポを足せません");
  });
});

// aurora をエージェントが使い、nimbus はどのエージェントも使っていないタスク。
function auroraInUse(): task.Task {
  const tk = orchestratedTask("github.com/kukv/aurora", "github.com/kukv/nimbus");
  return addPlanned(tk, tk.planSpawn(mustCheckout(tk, "aurora"), mustBranch("feature/x"), false));
}

describe("TestLeadCheckouts", () => {
  test("LeadCheckouts", () => {
    const tk = auroraInUse();
    expect(checkoutNames(tk.leadCheckouts())).toEqual(["nimbus"]);
    expect(tk.seniorWorktrees()).toEqual([mustCheckout(tk, "aurora").worktree]);
  });
});

describe("TestGiveCheckoutBranch", () => {
  const br = mustBranch("fix-login");

  test("そのチェックアウトの branch だけが変わる", () => {
    const tk = auroraInUse();
    const got = tk.giveCheckoutBranch(mustName("nimbus"), br);
    expect(got.checkouts).toEqual([mustCheckout(tk, "aurora"), { ...mustCheckout(tk, "nimbus"), branch: br }]);
    expect(got.agents).toEqual(tk.agents);
    expect(got.branch).toEqual(tk.branch);
    expect(mustCheckout(tk, "nimbus").branch.isZero()).toBe(true);
  });

  const tk = auroraInUse();
  const cases: [
    string,
    { tk: task.Task; name: string; err: typeof ConflictError | typeof NotFoundError; msg: string },
  ][] = [
    [
      "シニアが使っている",
      {
        tk,
        name: "aurora",
        err: ConflictError,
        msg: "いまの状態ではできません: aurora はシニアが使っているので、ブランチを持たせられません",
      },
    ],
    ["無い名前", { tk, name: "nope", err: NotFoundError, msg: "見つかりません: このタスクのリポではありません: nope" }],
    [
      "2 回目",
      {
        tk: tk.giveCheckoutBranch(mustName("nimbus"), br),
        name: "nimbus",
        err: ConflictError,
        msg: "いまの状態ではできません: もうブランチ fix-login にいます。このまま作業してください",
      },
    ],
  ];
  for (const [name, tc] of cases) {
    test(name, () => {
      const give = () => tc.tk.giveCheckoutBranch(mustName(tc.name), mustBranch("other"));
      expect(give).toThrow(tc.err);
      expect(give).toThrow(tc.msg);
    });
  }
});
