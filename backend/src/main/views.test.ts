import { describe, expect, test } from "bun:test";
import path from "node:path";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import * as command from "../domain/command/command";
import { quote } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import * as outcome from "../domain/outcome/outcome";
import * as remote from "../domain/remote/remote";
import * as repo from "../domain/repo/repo";
import * as task from "../domain/task/task";
import * as timeline from "../domain/timeline/timeline";
import * as usage from "../domain/usage/usage";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import type {
  AgentView,
  ChangesView,
  CommandView,
  ItemView,
  PullRequestView,
  QuestionView,
  ToolView,
} from "../rpc/views";
import * as timelinetest from "../timelinetest/timelinetest";
import { leadTask, soloTask } from "./helpers.test";
import {
  answerMap,
  blockerViews,
  changesView,
  commandViews,
  contextUsageView,
  itemViews,
  planUsageViews,
  pullRequestView,
  remoteView,
  remoteTimelineView,
  remoteWorkspaceViews,
  repoOptionViews,
  taskView,
  treeView,
} from "./views";

const stopped = (): agent.Status => "stopped";

describe("TestItemView", () => {
  test("ItemView", () => {
    const at = new Date(Date.UTC(2026, 11, 21, 9, 0, 0));
    const events = [
      timelinetest.event({ kind: "message", at, role: "user", text: "直して" }),
      timelinetest.event({
        kind: "tool_use",
        at,
        toolUseID: "tu1",
        toolName: "Read",
        input: { file_path: "a.go" },
      }),
      timelinetest.event({ kind: "tool_result", at, toolUseID: "tu1", output: "package a" }),
      timelinetest.event({
        kind: "tool_use",
        at,
        toolUseID: "tu2",
        toolName: "Grep",
        input: { pattern: "x" },
      }),
      timelinetest.event({
        kind: "tool_use",
        at,
        toolUseID: "tu3",
        toolName: timeline.toolWsSpawn,
        input: { repo: "aurora" },
      }),
      timelinetest.event({
        kind: "permission_request",
        at,
        requestID: "r1",
        toolName: "Bash",
        input: { command: "ls" },
      }),
    ];
    const items = timeline.build(events, () => true);

    const got = itemViews(items);
    expect(got).toHaveLength(3);
    const [msg, work, perm] = got;
    // at は toISOString(UTC でミリ秒まで書く)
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
        label: "エージェントを作成",
        input: `{"repo":"aurora"}`,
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

    // リードの会話では、やり取りの行が相手と本文を持つ
    const relay = itemViews(
      timeline.buildLead(
        [
          timelinetest.event({
            kind: "message",
            at,
            role: "user",
            from: "aurora",
            text: "終わりました",
          }),
        ],
        () => false,
      ),
    );
    expect(relay).toHaveLength(1);
    expect(relay[0]?.tools).toHaveLength(1);
    // 入力の無い行の input は ""
    expect(relay[0]?.tools[0]).toMatchObject({
      peer: "aurora",
      text: "終わりました",
      label: "メッセージを受信",
      done: true,
      input: "",
    });

    expect(itemViews(timeline.build([], () => false))).toEqual([]);
  });
});

describe("TestTreeView", () => {
  test("同じワークスペースに無いグループを指すタスクは未分類で返す", () => {
    const { tk } = soloTask();
    const group = { id: workspace.newGroupID(), title: workspace.newGroupTitle("Login") };
    const alpha = workspace.open(tk.workspace, fspathtest.abs("/ws/alpha"), []);
    const beta = workspace.addGroup(workspace.open(workspace.newName("beta"), fspathtest.abs("/ws/beta"), []), group);
    const grouped = tk.moveTo(group.id);
    const [before] = treeView([workspace.addGroup(alpha, group)], [grouped], stopped, []);
    expect(before.groups).toEqual([{ id: group.id.toString(), title: "Login" }]);
    expect(before.tasks[0]?.groupId).toBe(group.id.toString());

    const [after] = treeView([alpha, beta], [grouped, grouped.with({ id: task.newID() }).archive()], stopped, []);
    expect(after.groups).toEqual([]);
    expect(after.tasks).toMatchObject([{ id: tk.id.toString(), groupId: "" }]);
    expect(after.archivedTasks).toMatchObject([{ groupId: "" }]);
  });

  test("TreeView", () => {
    const { tk, a } = soloTask();
    const alpha = workspace.open(tk.workspace, fspathtest.abs("/ws/alpha"), [a.repo]);
    const beta = workspace.open(workspace.newName("beta"), fspathtest.abs("/ws/beta"), []);
    const status = (id: agent.ID): agent.Status => (id.equals(a.id) ? "waiting" : "stopped");

    const got = treeView([alpha, beta], [tk], status, []);
    expect(got.map((w) => w.name)).toEqual(["alpha", "beta"]);
    // ディレクトリは記録のまま出す(今の置き場所から組み立てない)
    expect(got[0]?.dir).toBe(fspathtest.path("/ws/alpha"));
    expect(got[1]?.dir).toBe(fspathtest.path("/ws/beta"));
    expect(got[0]?.tasks).toHaveLength(1);
    expect(got[0]?.repos).toEqual([fspathtest.path("/ghq/github.com/kukv/tsumugi")]);
    const tv = got[0]?.tasks[0];
    expect(tv).toMatchObject({ id: tk.id.toString(), name: "feature/login", workspace: "alpha" });
    expect(tv?.agents).toHaveLength(1);
    const want: AgentView = {
      id: a.id.toString(),
      role: "agent",
      name: "tsumugi",
      title: "tsumugi",
      repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
      repoPath: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
      branch: "feature/login",
      worktree: fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"),
      status: "waiting",
      closed: false,
      started: true,
      choice: { ai: "claude", model: "", effort: "" },
    };
    expect(tv?.agents[0]).toEqual(want);
    expect(tv?.outcomes).toEqual([
      { agentId: a.id.toString(), worktree: "tsumugi", branch: "feature/login", lead: false, closed: false },
    ]);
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
    expect(got).toEqual([
      { agent: "tsumugi", worktree: a.worktree.toString(), uncommitted: [], unpushed: 2, submodules: false },
    ]);
  });
});

describe("TestQuestionItemView", () => {
  test("QuestionItemView", () => {
    const input: unknown = JSON.parse(
      `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":"暖色"}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[]}]}`,
    );
    const items = timeline.build(
      [
        timelinetest.event({ kind: "permission_request", requestID: "q1", toolName: "AskUserQuestion", input }),
        timelinetest.event({
          kind: "permission_resolved",
          requestID: "q1",
          outcome: "allow",
          answers: new Map([
            ["色は？", "赤"],
            ["果物は？", "りんご"],
          ]),
        }),
        timelinetest.event({
          kind: "permission_request",
          requestID: "r1",
          toolName: "Bash",
          input: { command: "ls" },
        }),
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

test("表示名を付けたエージェントは、title に表示名、name に名前を出す", () => {
  const { tk, a } = leadTask();
  const titled = tk.replaceAgent(a.with({ title: agent.newTitle("ログインの修正") }));
  expect(taskView(titled, stopped, []).agents[1]).toMatchObject({ name: a.name.toString(), title: "ログインの修正" });
});

describe("TestTreeViewPutsLeadFirst", () => {
  test("TreeViewPutsLeadFirst", () => {
    const { tk, o, a } = leadTask();
    const roots: fspath.Abs[] = [fspathtest.abs("/ghq")];
    const branched = task.giveCheckoutBranch(tk, agent.newName("warden-tf"), branch.newName("feature/sso"));
    const got = taskView(branched, stopped, roots);
    expect(got.agents).toHaveLength(3);
    const wantLead: AgentView = {
      id: o.id.toString(),
      role: "lead",
      name: "lead",
      title: "lead",
      repo: "",
      repoPath: "",
      branch: "",
      worktree: fspathtest.path("/ws/alpha/tasks/feature-sso"),
      status: "stopped",
      closed: false,
      started: false,
      choice: { ai: "claude", model: "", effort: "" },
    };
    expect(got.agents[0]).toEqual(wantLead);
    expect(got.agents[1]).toMatchObject({
      id: a.id.toString(),
      role: "agent",
      repo: path.join("ghq", "github.com", "kukv", "aurora"),
      repoPath: fspathtest.path("/ghq/github.com/kukv/aurora"),
    });
    expect(got.agents[2]).toMatchObject({ name: "aurora-2", role: "agent" });
    expect(got.outcomes).toMatchObject([
      { agentId: o.id.toString(), worktree: "warden-tf", branch: "feature/sso", lead: true, closed: false },
      { agentId: a.id.toString(), worktree: "aurora", branch: "feature/sso", lead: false },
      { worktree: "aurora-2", branch: "feature/sso-2", lead: false },
    ]);
  });
});

describe("TestItemViewCarriesSender", () => {
  test("ItemViewCarriesSender", () => {
    const at = new Date(Date.UTC(2026, 11, 21, 9, 0, 0));
    const items = timeline.build(
      [
        timelinetest.event({
          kind: "message",
          at,
          role: "user",
          from: "aurora",
          text: "終わりました",
        }),
        timelinetest.event({ kind: "message", at, role: "user", to: "aurora", text: "直して" }),
      ],
      () => false,
    );

    const got = itemViews(items);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ from: "aurora", to: "", outgoing: false });
    expect(got[1]).toMatchObject({ from: "", to: "aurora", outgoing: true });
  });
});

describe("TestItemViewCarriesRewritable", () => {
  test("ItemViewCarriesRewritable", () => {
    const say = (id: string) =>
      timelinetest.event({ kind: "message", role: "user", text: "直して", messageID: id || undefined });
    const got = itemViews(timeline.build([say("m1"), say("")], () => false, new Set(["m1"])));
    expect(got[0]).toMatchObject({ messageId: "m1", rewritable: true });
    expect(got[1]).toMatchObject({ messageId: "", rewritable: false });
  });
});

test("話し手の無い古い発言は、role を空にする", () => {
  const [got] = itemViews(timeline.build([timelinetest.event({ kind: "message", text: "古い" })], () => false));
  expect(got).toMatchObject({ kind: "message", role: "", text: "古い", outgoing: false });
});

describe("TestItemViewCarriesFailure", () => {
  test("ItemViewCarriesFailure", () => {
    const items = timeline.build(
      [
        timelinetest.event({
          kind: "tool_use",
          toolUseID: "W",
          toolName: timeline.toolWsMsg,
          input: { to: "warden-tf", text: "直して" },
        }),
        timelinetest.event({ kind: "tool_result", toolUseID: "W", output: "送れません", isError: true }),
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
    expect(pullRequestView(undefined, "absent")).toEqual(emptyPullRequest);
    const got = pullRequestView(
      {
        number: 7,
        url: "https://github.com/kukv/tsumugi/pull/7",
        title: "fix: a",
        state: "draft",
        review: "changes_requested",
        ci: "failure",
        createdAt: new Date(0),
      },
      "present",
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

// GitHub のリポジトリでなければ、PR は無い扱いにして notHosted を立てる
describe("TestPullRequestViewNotHosted", () => {
  test("PullRequestViewNotHosted", () => {
    expect(pullRequestView(undefined, "not_hosted")).toEqual({ ...emptyPullRequest, notHosted: true });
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

describe("TestPlanUsageViews", () => {
  const takenAt = new Date(Date.UTC(2026, 11, 26, 9, 0, 0));

  test("取れた AI が無いか、枠が無ければ []", () => {
    expect(planUsageViews(new Map())).toEqual([]);
    expect(planUsageViews(new Map([["openai", new usage.Plan({ windows: [], takenAt })]]))).toEqual([]);
  });

  test("Claude、OpenAI の順に、枠の名前と戻る時刻を詰める。分からない時刻は空", () => {
    const openai = new usage.Plan({ windows: [new usage.Window({ minutes: 43200, percent: 7 })], takenAt });
    const resetsAt = new Date(Date.UTC(2026, 11, 26, 12, 0, 0));
    const claude = new usage.Plan({ windows: [new usage.Window({ minutes: 300, percent: 42, resetsAt })], takenAt });
    expect(
      planUsageViews(
        new Map([
          ["openai", openai],
          ["claude", claude],
        ]),
      ),
    ).toEqual([
      {
        ai: "claude",
        windows: [{ name: "5h", percent: 42, resetsAt: "2026-12-26T12:00:00.000Z" }],
        takenAt: "2026-12-26T09:00:00.000Z",
      },
      { ai: "openai", windows: [{ name: "30日", percent: 7, resetsAt: "" }], takenAt: "2026-12-26T09:00:00.000Z" },
    ]);
  });
});

describe("TestContextUsageView", () => {
  test("値が無ければ known が false で、ほかはゼロ値", () => {
    expect(contextUsageView(undefined)).toEqual({ known: false, percent: 0, tokens: 0, maxTokens: 0, high: false });
  });

  test("割合・トークン数・上限と、高いかを詰める", () => {
    const context = new usage.Context({ percent: 85, tokens: 170000, maxTokens: 200000 });
    expect(contextUsageView(context)).toEqual({
      known: true,
      percent: 85,
      tokens: 170000,
      maxTokens: 200000,
      high: true,
    });
  });
});

describe("remoteView", () => {
  test("アドレスの無い相手は null にする", () => {
    const peer = {
      name: "n",
      number: "1",
      connected: false,
      problem: undefined,
      canListTasks: false,
      canReadTimeline: false,
      canSend: false,
      acceptsSend: false,
    };
    const view = remoteView({
      code: undefined,
      addresses: [],
      peers: [
        { ...peer, fingerprint: remote.newFingerprint("ab".repeat(32)), address: remote.newAddress("192.0.2.1") },
        { ...peer, fingerprint: remote.newFingerprint("cd".repeat(32)), address: undefined },
      ],
      request: undefined,
      waitingNumber: undefined,
      blocked: undefined,
      listenError: undefined,
      canRenewKey: false,
    });
    expect(view.peers.map((p) => p.address)).toEqual(["192.0.2.1", null]);
  });

  test.each([true, false])("鍵を作り直せるか(%s)を渡す", (canRenewKey) => {
    const view = remoteView({
      code: undefined,
      addresses: [],
      peers: [],
      request: undefined,
      waitingNumber: undefined,
      blocked: undefined,
      listenError: undefined,
      canRenewKey,
    });
    expect(view.canRenewKey).toBe(canRenewKey);
  });

  test.each([
    [true, false],
    [false, true],
  ])("送れるか(%s)と、送信を許しているか(%s)を渡す", (canSend, acceptsSend) => {
    const view = remoteView({
      code: undefined,
      addresses: [],
      peers: [
        {
          fingerprint: remote.newFingerprint("ab".repeat(32)),
          name: "n",
          number: "1",
          address: undefined,
          connected: true,
          problem: undefined,
          canListTasks: true,
          canReadTimeline: true,
          canSend,
          acceptsSend,
        },
      ],
      request: undefined,
      waitingNumber: undefined,
      blocked: undefined,
      listenError: undefined,
      canRenewKey: false,
    });
    expect(view.peers[0]).toMatchObject({ canSend, acceptsSend });
  });
});

describe("itemViews の via", () => {
  test("別の PC から届いた発言は、覚えた名前を持つ。ほかは空", () => {
    const events = [
      timelinetest.event({ kind: "message", role: "user", text: "手元" }),
      timelinetest.event({ kind: "message", role: "user", text: "別", via: "仕事の PC" }),
    ];
    expect(itemViews(timeline.build(events, () => true)).map((i) => i.via)).toEqual(["", "仕事の PC"]);
  });
});

describe("remoteTimelineView", () => {
  const at = new Date("2026-12-21T09:00:00Z");
  const blank: Omit<ItemView, "kind"> = {
    at: "2026-12-21T09:00:00.000Z",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    tools: [],
    questions: [],
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
  };
  const tool = { label: "l", input: "i", output: "o", isError: false, done: true, peer: "", text: "" };

  test("別の PC から届いた発言は、名前の代わりに決まった文を持つ", () => {
    const got = remoteTimelineView({
      omitted: 0,
      items: [{ kind: "message", at, role: "user", text: "直して", attachments: [], via: true }],
    });
    expect(got.items).toEqual([
      { ...blank, kind: "message", role: "user", text: "直して", outgoing: true, via: "別の PC" },
    ]);
  });

  test("届いた項目を画面の形にし、無い項目と ID は空にする", () => {
    const got = remoteTimelineView({
      omitted: 3,
      items: [
        { kind: "message", at, role: "user", text: "直して", attachments: ["a.png"] },
        { kind: "message", at, role: "assistant", text: "はい", to: "aurora", failure: "無理", attachments: [] },
        { kind: "message", at, role: "user", text: "中継", from: "aurora", attachments: [] },
        { kind: "message", at, role: undefined, text: "古い", attachments: [] },
        {
          kind: "work",
          at,
          tools: [
            { name: "Read", ...tool },
            { name: "Bash", ...tool },
          ],
        },
        { kind: "permission", at, toolName: "Bash", input: "ls -la", status: "pending" },
        {
          kind: "question",
          at,
          status: "allow",
          questions: [{ text: "色は？", header: "色", multiSelect: false, options: [], answer: undefined }],
        },
        { kind: "error", at, text: "失敗" },
        { kind: "compacted", at },
        { kind: "cleared", at },
        { kind: "unsupported", at },
      ],
    });

    expect(got).toEqual({
      omitted: 3,
      items: [
        {
          ...blank,
          kind: "message",
          role: "user",
          text: "直して",
          outgoing: true,
          attachments: [{ id: "", name: "a.png", size: 0, image: false }],
        },
        { ...blank, kind: "message", role: "assistant", text: "はい", to: "aurora", failure: "無理" },
        { ...blank, kind: "message", role: "user", text: "中継", from: "aurora" },
        { ...blank, kind: "message", text: "古い" },
        {
          ...blank,
          kind: "work",
          tools: [
            { id: "0", name: "Read", ...tool },
            { id: "1", name: "Bash", ...tool },
          ],
        },
        { ...blank, kind: "permission", toolName: "Bash", input: "ls -la", permission: "pending" },
        {
          ...blank,
          kind: "question",
          permission: "allow",
          questions: [{ text: "色は？", header: "色", multiSelect: false, options: [], answer: "" }],
        },
        { ...blank, kind: "error", text: "失敗" },
        { ...blank, kind: "compacted" },
        { ...blank, kind: "cleared" },
        { ...blank, kind: "unsupported" },
      ],
    });
  });
});

test("相手のエージェントの名前と表示名を詰め、届かなかったものは空にする", () => {
  const a = { id: "a1", role: "agent" as const, status: "idle" as const, closed: false };
  const agents = [{ ...a, name: "impl", title: "実装" }, a];
  const got = remoteWorkspaceViews([{ title: "w", tasks: [{ id: "t1", title: "t", agents }] }]);
  expect(got[0]?.tasks[0]?.agents).toEqual([
    { ...a, name: "impl", title: "実装" },
    { ...a, name: "", title: "" },
  ]);
});
