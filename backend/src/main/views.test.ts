import { describe, expect, test } from "bun:test";
import path from "node:path";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import * as command from "../domain/command/command";
import { quote } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import * as outcome from "../domain/outcome/outcome";
import * as repo from "../domain/repo/repo";
import * as task from "../domain/task/task";
import * as timeline from "../domain/timeline/timeline";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import type { AgentView, ChangesView, CommandView, PullRequestView, QuestionView, ToolView } from "../rpc/views";
import {
  answerMap,
  blockerViews,
  changesView,
  commandViews,
  itemViews,
  pullRequestView,
  repoOptionViews,
  taskView,
  treeView,
} from "./views";

// Go の spec_test.go の soloTask。
function soloTask(): { tk: task.Task; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/login");
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000002"),
    agent.newName("tsumugi"),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/tsumugi")),
    fspathtest.abs("/ghq/github.com/kukv/tsumugi"),
    fspathtest.abs("/ws/alpha/tasks/feature-login/tsumugi"),
    branch.newName("feature/login"),
    branch.newName("main"),
  );
  return { tk: task.createSolo(task.parseID("0193f3a0-0000-7000-8000-000000000001"), ws, name, a), a };
}

// Go の spec_test.go の orchestratedTask。
function orchestratedTask(): { tk: task.Task; o: agent.Agent; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/sso");
  const dir = task.dirFor(ws, name);
  const checkout = (owner: string, n: string, base: string): task.Checkout => ({
    name: agent.newName(n),
    repo: repo.newPath(fspathtest.path(`/ghq/github.com/${owner}/${n}`)),
    repoDir: fspathtest.abs(`/ghq/github.com/${owner}/${n}`),
    worktree: dir.join(n),
    base: branch.newName(base),
  });
  const cs = [checkout("kukv", "br-cluster", "main"), checkout("bright-room", "zitadel-tf", "develop")];
  const c0 = cs[0];
  if (c0 === undefined) throw new Error("checkout がありません");
  const o = agent.newOrchestrator(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), dir);
  const created = task.createOrchestrated(task.parseID("0193f3a0-0000-7000-8000-000000000001"), ws, name, o, cs);
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000004"),
    c0.name,
    c0.repo,
    c0.repoDir,
    c0.worktree,
    branch.newName("feature/sso"),
    c0.base,
  );
  const a2 = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000005"),
    agent.newName("br-cluster-2"),
    c0.repo,
    c0.repoDir,
    dir.join("br-cluster-2"),
    branch.newName("feature/sso-2"),
    c0.base,
  );
  return { tk: created.with({ agents: [a, a2] }), o, a };
}

const stopped = (): agent.Status => agent.statusStopped;

describe("TestItemView", () => {
  test("ItemView", () => {
    const at = new Date(Date.UTC(2026, 11, 21, 9, 0, 0));
    const events = [
      new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleUser, text: "直して" }),
      new timeline.Event({
        kind: timeline.kindToolUse,
        at,
        toolUseID: "tu1",
        toolName: "Read",
        input: { file_path: "a.go" },
      }),
      new timeline.Event({ kind: timeline.kindToolResult, at, toolUseID: "tu1", output: "package a" }),
      new timeline.Event({ kind: timeline.kindToolUse, at, toolUseID: "tu2", toolName: "Grep", input: { pattern: "x" } }),
      new timeline.Event({
        kind: timeline.kindToolUse,
        at,
        toolUseID: "tu3",
        toolName: timeline.toolWsSpawn,
        input: { repo: "br-cluster" },
      }),
      new timeline.Event({ kind: timeline.kindPermission, at, requestID: "r1", toolName: "Bash", input: { command: "ls" } }),
    ];
    const items = timeline.build(events, () => true);

    const got = itemViews(items);
    expect(got).toHaveLength(3);
    const [msg, work, perm] = got;
    // at は toISOString(Go の RFC3339Nano と違い、ミリ秒まで書く)
    expect(msg).toMatchObject({ kind: "message", role: "user", text: "直して", at: "2026-12-21T09:00:00.000Z" });
    expect(msg?.tools).toEqual([]);
    const wantTools: ToolView[] = [
      {
        id: "tu1",
        name: "Read",
        label: "Read",
        input: `{"file_path":"a.go"}`,
        output: "package a",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "tu2",
        name: "Grep",
        label: "Grep",
        input: `{"pattern":"x"}`,
        output: "",
        isError: false,
        done: false,
        peer: "",
        text: "",
      },
      {
        id: "tu3",
        name: timeline.toolWsSpawn,
        label: "エージェントを作る",
        input: `{"repo":"br-cluster"}`,
        output: "",
        isError: false,
        done: false,
        peer: "",
        text: "",
      },
    ];
    expect(work?.kind).toBe("work");
    expect(work?.tools).toEqual(wantTools);
    expect(perm).toMatchObject({
      kind: "permission",
      permission: "pending",
      requestId: "r1",
      toolName: "Bash",
      input: `{"command":"ls"}`,
    });
    expect(perm?.tools).toEqual([]);

    // オーケストレーターの会話では、やり取りの行が相手と本文を持つ
    const relay = itemViews(
      timeline.buildOrchestrator(
        [
          new timeline.Event({
            kind: timeline.kindMessage,
            at,
            role: timeline.roleUser,
            from: "br-cluster",
            text: "終わりました",
          }),
        ],
        () => false,
      ),
    );
    expect(relay).toHaveLength(1);
    expect(relay[0]?.tools).toHaveLength(1);
    // 入力の無い行の input は "" (Go の空の json.RawMessage)
    expect(relay[0]?.tools[0]).toMatchObject({
      peer: "br-cluster",
      text: "終わりました",
      label: "メッセージが届く",
      done: true,
      input: "",
    });

    expect(itemViews(timeline.build([], () => false))).toEqual([]);
  });
});

describe("TestTreeView", () => {
  test("TreeView", () => {
    const { tk, a } = soloTask();
    const alpha = workspace.open(tk.workspace, fspathtest.abs("/ws/alpha"), [a.repo]);
    const beta = workspace.open(workspace.newName("beta"), fspathtest.abs("/ws/beta"), []);
    const status = (id: agent.ID): agent.Status => (id.equals(a.id) ? agent.statusWaiting : agent.statusStopped);

    const got = treeView([alpha, beta], [tk], status, []);
    expect(got.map((w) => w.name)).toEqual(["alpha", "beta"]);
    // ディレクトリは記録のまま出す(今の置き場所から組み立てない)
    expect(got[0]?.dir).toBe(fspathtest.path("/ws/alpha"));
    expect(got[1]?.dir).toBe(fspathtest.path("/ws/beta"));
    expect(got[0]?.tasks).toHaveLength(1);
    expect(got[0]?.repos).toEqual([fspathtest.path("/ghq/github.com/kukv/tsumugi")]);
    const tv = got[0]?.tasks[0];
    expect(tv).toMatchObject({ id: tk.id.toString(), name: "feature/login", workspace: "alpha", solo: true });
    expect(tv?.agents).toHaveLength(1);
    const want: AgentView = {
      id: a.id.toString(),
      role: "agent",
      name: "tsumugi",
      repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
      repoPath: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
      branch: "feature/login",
      worktree: fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"),
      status: "waiting",
    };
    expect(tv?.agents[0]).toEqual(want);
    // 空の一覧も JSON で null にならないよう [] にする
    expect(got[1]?.repos).toEqual([]);
    expect(got[1]?.tasks).toEqual([]);
    expect(treeView([], [], status, [])).toEqual([]);
  });
});

describe("TestBlockerView", () => {
  test("BlockerView", () => {
    const { tk, a } = soloTask();
    const blockers = tk.blockers(new Map([[a.worktree.toString(), new task.Dirtiness({ unpushed: 2 })]]));

    const got = blockerViews(blockers);
    expect(got).toEqual([{ agent: "tsumugi", worktree: a.worktree.toString(), uncommitted: [], unpushed: 2 }]);
  });
});

describe("TestQuestionItemView", () => {
  test("QuestionItemView", () => {
    const input = JSON.parse(
      `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":"暖色"}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[]}]}`,
    );
    const items = timeline.build(
      [
        new timeline.Event({ kind: timeline.kindPermission, requestID: "q1", toolName: "AskUserQuestion", input }),
        new timeline.Event({
          kind: timeline.kindPermissionResolved,
          requestID: "q1",
          outcome: timeline.outcomeAllow,
          answers: new Map([
            ["色は？", "赤"],
            ["果物は？", "りんご"],
          ]),
        }),
        new timeline.Event({ kind: timeline.kindPermission, requestID: "r1", toolName: "Bash", input: { command: "ls" } }),
      ],
      () => false,
    );

    const got = itemViews(items);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ kind: "question", permission: "allow", requestId: "q1" });
    const want: QuestionView[] = [
      {
        text: "色は？",
        header: "色",
        multiSelect: false,
        options: [{ label: "赤", description: "暖色" }],
        answer: "赤",
      },
      { text: "果物は？", header: "果物", multiSelect: true, options: [], answer: "りんご" },
    ];
    expect(got[0]?.questions).toEqual(want);
    // 質問でない項目も questions は [] にする
    expect(got[1]?.kind).toBe("permission");
    expect(got[1]?.questions).toEqual([]);
  });
});

describe("TestAnswerMap", () => {
  test("AnswerMap", () => {
    const got = answerMap([
      { question: "色は？", labels: ["赤"], other: "" },
      { question: "果物は？", labels: ["りんご", "みかん"], other: "" },
      { question: "犬は？", labels: ["柴"], other: "雑種" },
      { question: "猫は？", labels: [], other: "三毛" },
      { question: "鳥は？", labels: [], other: "  " },
    ]);
    const want = new Map([
      ["色は？", "赤"],
      ["果物は？", "りんご, みかん"],
      ["犬は？", "柴, 雑種"],
      ["猫は？", "三毛"],
      ["鳥は？", ""],
    ]);
    expect(got).toEqual(want);
  });
});

describe("TestTreeViewPutsOrchestratorFirst", () => {
  test("TreeViewPutsOrchestratorFirst", () => {
    const { tk, o, a } = orchestratedTask();
    const roots: fspath.Abs[] = [fspathtest.abs("/ghq")];
    const got = taskView(tk, stopped, roots);
    expect(got.solo).toBe(false);
    expect(got.agents).toHaveLength(3);
    const wantOrchestrator: AgentView = {
      id: o.id.toString(),
      role: "orchestrator",
      name: "orchestrator",
      repo: "",
      repoPath: "",
      branch: "",
      worktree: fspathtest.path("/ws/alpha/tasks/feature-sso"),
      status: "stopped",
    };
    expect(got.agents[0]).toEqual(wantOrchestrator);
    expect(got.agents[1]).toMatchObject({
      id: a.id.toString(),
      role: "agent",
      repo: path.join("ghq", "github.com", "kukv", "br-cluster"),
      repoPath: fspathtest.path("/ghq/github.com/kukv/br-cluster"),
    });
    expect(got.agents[2]).toMatchObject({ name: "br-cluster-2", role: "agent" });

    const { tk: solo, a: sa } = soloTask();
    const sv = taskView(solo, stopped, roots);
    expect(sv.agents).toHaveLength(1);
    expect(sv.agents[0]).toMatchObject({ id: sa.id.toString(), role: "agent" });
  });
});

describe("TestItemViewCarriesSender", () => {
  test("ItemViewCarriesSender", () => {
    const at = new Date(Date.UTC(2026, 11, 21, 9, 0, 0));
    const items = timeline.build(
      [
        new timeline.Event({
          kind: timeline.kindMessage,
          at,
          role: timeline.roleUser,
          from: "br-cluster",
          text: "終わりました",
        }),
        new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleUser, to: "br-cluster", text: "直して" }),
      ],
      () => false,
    );

    const got = itemViews(items);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ from: "br-cluster", to: "", outgoing: false });
    expect(got[1]).toMatchObject({ from: "", to: "br-cluster", outgoing: true });
  });
});

describe("TestItemViewCarriesFailure", () => {
  test("ItemViewCarriesFailure", () => {
    const items = timeline.build(
      [
        new timeline.Event({
          kind: timeline.kindToolUse,
          toolUseID: "W",
          toolName: timeline.toolWsMsg,
          input: { to: "zitadel-tf", text: "直して" },
        }),
        new timeline.Event({ kind: timeline.kindToolResult, toolUseID: "W", output: "送れません", isError: true }),
      ],
      () => false,
    );

    const got = itemViews(items);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: "message", failure: "送れません" });
  });
});

const emptyPullRequest: PullRequestView = {
  exists: false,
  notHosted: false,
  number: 0,
  url: "",
  title: "",
  state: "",
  review: "",
  ci: "",
};

describe("TestPullRequestView", () => {
  test("PullRequestView", () => {
    expect(pullRequestView({ ok: false }, outcome.presenceAbsent)).toEqual(emptyPullRequest);
    const got = pullRequestView(
      {
        ok: true,
        value: {
          number: 7,
          url: "https://github.com/kukv/tsumugi/pull/7",
          title: "fix: a",
          state: outcome.stateDraft,
          review: outcome.reviewChangesRequested,
          ci: outcome.ciFailure,
          createdAt: new Date(0),
        },
      },
      outcome.presencePresent,
    );
    const want: PullRequestView = {
      exists: true,
      notHosted: false,
      number: 7,
      url: "https://github.com/kukv/tsumugi/pull/7",
      title: "fix: a",
      state: "draft",
      review: "changes_requested",
      ci: "failure",
    };
    expect(got).toEqual(want);
  });
});

// GitHub のリポジトリでなければ、PR は無い扱いにして NotHosted を立てる
describe("TestPullRequestViewNotHosted", () => {
  test("PullRequestViewNotHosted", () => {
    expect(pullRequestView({ ok: false }, outcome.presenceNotHosted)).toEqual({ ...emptyPullRequest, notHosted: true });
  });
});

// エージェントの Repo は置き場所からの見出し。どの置き場所にも入らなければ絶対パス
describe("TestAgentViewUsesLabel", () => {
  const { tk: solo } = soloTask();
  const tests: { roots: fspath.Abs[]; want: string }[] = [
    { roots: [fspathtest.abs("/ghq/github.com")], want: path.join("github.com", "kukv", "tsumugi") },
    { roots: [], want: fspathtest.path("/ghq/github.com/kukv/tsumugi") },
  ];
  for (const tt of tests) {
    test(quote(tt.roots.map((r) => r.toString()).join(",")), () => {
      const ag = taskView(solo, stopped, tt.roots).agents[0];
      expect(ag?.repo).toBe(tt.want);
      expect(ag?.repoPath).toBe(fspathtest.path("/ghq/github.com/kukv/tsumugi"));
    });
  }
});

describe("TestChangesView", () => {
  test("ChangesView", () => {
    const got = changesView(new outcome.Changes({ files: 2, added: 30, deleted: 4, commits: 1, uncommitted: 5 }));
    const want: ChangesView = { files: 2, added: 30, deleted: 4, uncommitted: 5, canOpenPullRequest: true };
    expect(got).toEqual(want);
  });
});

describe("TestCommandViewsEmptyIsNotNil", () => {
  test("CommandViewsEmptyIsNotNil", () => {
    expect(commandViews([])).toEqual([]);
    const got = commandViews([
      new command.Command({ name: "review", description: "レビューする", argumentHint: "[PR]" }),
    ]);
    const want: CommandView[] = [{ name: "review", description: "レビューする", argumentHint: "[PR]" }];
    expect(got).toEqual(want);
  });
});

// Go に無いテスト(Go の views_test.go は repoOptionViews を確かめていない)。
describe("repoOptionViews", () => {
  test("パス・フォルダ名・見出し・選べない理由を詰める", () => {
    const roots = [fspathtest.abs("/ghq")];
    const ok = repo.judge(fspathtest.abs("/ghq/github.com/kukv/tsumugi"), true);
    const bad = repo.judge(fspathtest.abs("/ghq/github.com/kukv/bad name"), true);
    expect(repoOptionViews([ok, bad], roots)).toEqual([
      {
        path: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
        name: "tsumugi",
        label: path.join("ghq", "github.com", "kukv", "tsumugi"),
        problem: "",
      },
      {
        path: fspathtest.path("/ghq/github.com/kukv/bad name"),
        name: "bad name",
        label: path.join("ghq", "github.com", "kukv", "bad name"),
        problem: "フォルダ名に使えない文字があります",
      },
    ]);
    expect(repoOptionViews([], roots)).toEqual([]);
  });
});
