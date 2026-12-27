import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as timeline from "./timeline";

const t0 = new Date(Date.UTC(2026, 11, 20, 10, 0, 0));
const after = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

const neverLive = () => false;

const ev = (init: timeline.EventInit) => new timeline.Event(init);
const use = (init: Omit<timeline.EventInit, "kind">) => ev({ kind: timeline.kindToolUse, ...init });
const result = (init: Omit<timeline.EventInit, "kind">) => ev({ kind: timeline.kindToolResult, ...init });
const message = (init: Omit<timeline.EventInit, "kind">) => ev({ kind: timeline.kindMessage, ...init });
const request = (init: Omit<timeline.EventInit, "kind">) => ev({ kind: timeline.kindPermission, ...init });
const resolved = (init: Omit<timeline.EventInit, "kind">) => ev({ kind: timeline.kindPermissionResolved, ...init });
const user = timeline.roleUser;
const assistant = timeline.roleAssistant;

// xs[i]。範囲の外なら落とす
function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`index ${i} out of range`);
  return x;
}

const itemKinds = (items: readonly timeline.Item[]) => items.map((i) => i.kind);

describe("TestBuildGroupsWork", () => {
  test("BuildGroupsWork", () => {
    const events = [
      use({ at: t0, toolUseID: "A", toolName: "Read", input: { a: 1 } }),
      use({ at: after(1), toolUseID: "B", toolName: "Bash" }),
      result({ at: after(2), toolUseID: "B", output: "out-B" }),
      result({ at: after(3), toolUseID: "A", output: "out-A", isError: true }),
    ];
    const items = timeline.build(events, neverLive);
    expect(itemKinds(items)).toEqual([timeline.itemWork]);
    const tools = at(items, 0).tools;
    expect(tools.map((t) => t.id)).toEqual(["A", "B"]);
    expect(at(tools, 0)).toMatchObject({ done: true, output: "out-A", isError: true });
    expect(at(tools, 1)).toMatchObject({ done: true, output: "out-B", isError: false });
    expect(at(items, 0).at).toEqual(t0);
  });
});

describe("TestBuildDropsOrphanResult", () => {
  test("BuildDropsOrphanResult", () => {
    const items = timeline.build([use({ toolUseID: "A" }), result({ toolUseID: "X", output: "?" })], neverLive);
    expect(items.length).toBe(1);
    expect(at(items, 0).tools.length).toBe(1);
    expect(at(at(items, 0).tools, 0).done).toBe(false);
  });
});

describe("TestBuildMessageSplitsWork", () => {
  test("BuildMessageSplitsWork", () => {
    const items = timeline.build(
      [use({ toolUseID: "A" }), message({ role: assistant, text: "hi" }), use({ toolUseID: "B" })],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemWork, timeline.itemMessage, timeline.itemWork]);
    expect(timeline.isAssistant(at(items, 1).role)).toBe(true);
    expect(at(items, 1).text).toBe("hi");
  });
});

describe("TestBuildPermissionStatus", () => {
  test("BuildPermissionStatus", () => {
    const req = (id: string) => request({ requestID: id, toolName: "Bash", input: {} });
    const events = [
      req("r1"),
      resolved({ requestID: "r1", outcome: timeline.outcomeAllow }),
      req("r2"),
      req("r3"),
      resolved({ requestID: "r4", outcome: timeline.outcomeDeny }),
      req("r4"), // 解決はこの前にあるので対象外
    ];
    const items = timeline.build(events, (id) => id === "r2");
    expect(items.map((i) => i.permission)).toEqual([
      timeline.permissionAllowed,
      timeline.permissionPending,
      timeline.permissionExpired,
      timeline.permissionExpired,
    ]);
    expect(at(items, 0).toolName).toBe("Bash");
    expect(at(items, 0).requestID).toBe("r1");
  });
});

describe("TestBuildResolvedDeny", () => {
  test("BuildResolvedDeny", () => {
    const items = timeline.build(
      [request({ requestID: "r" }), resolved({ requestID: "r", outcome: timeline.outcomeDeny })],
      () => true,
    );
    expect(items.length).toBe(1);
    expect(timeline.isPermissionDenied(at(items, 0).permission)).toBe(true);
  });
});

describe("TestBuildTurnEnd", () => {
  test("BuildTurnEnd", () => {
    const items = timeline.build(
      [
        ev({ kind: timeline.kindSession, sessionID: "s" }),
        ev({ kind: timeline.kindTurnEnd, text: "ok" }),
        ev({ kind: timeline.kindTurnEnd, text: "boom", isError: true }),
        ev({ kind: timeline.kindError, text: "bad" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemError, timeline.itemError]);
    expect(items.map((i) => i.text)).toEqual(["boom", "bad"]);
  });
});

describe("TestBuildEmptyIsNonNil", () => {
  test("BuildEmptyIsNonNil", () => {
    expect(timeline.build([], neverLive)).toEqual([]);
    const items = timeline.build([use({ toolUseID: "A" })], neverLive);
    expect(Array.isArray(at(items, 0).tools)).toBe(true);
  });
});

describe("TestParseKind", () => {
  test("ParseKind", () => {
    expect(timeline.isToolUse(timeline.parseKind("tool_use"))).toBe(true);
    expect(() => timeline.parseKind("nope")).toThrow(ValidationError);
    expect(() => timeline.parseKind("nope")).toThrow('入力が正しくありません: 記録の種類 "nope" が正しくありません');
  });
});

describe("TestBuildResultAttachesToClosedWork", () => {
  test("BuildResultAttachesToClosedWork", () => {
    const items = timeline.build(
      [
        use({ toolUseID: "A" }),
        request({ requestID: "r" }),
        resolved({ requestID: "r", outcome: timeline.outcomeAllow }),
        result({ toolUseID: "A", output: "out-A" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemWork, timeline.itemPermission]);
    expect(at(at(items, 0).tools, 0)).toMatchObject({ done: true, output: "out-A" });
  });
});

// askInput は手動の確認で届いた AskUserQuestion の入力と同じ形。
const askInput = `{"questions":[{"question":"push してよいですか？","header":"push と PR","multiSelect":false,"options":[{"label":"push する","description":"origin に送る"},{"label":"やめる","description":"手元に残す"}]}]}`;

describe("TestBuildQuestion", () => {
  test("BuildQuestion", () => {
    const items = timeline.build(
      [request({ at: t0, requestID: "q1", toolName: "AskUserQuestion", input: JSON.parse(askInput) })],
      () => true,
    );
    expect(itemKinds(items)).toEqual([timeline.itemQuestion]);
    expect(timeline.isPermissionPending(at(items, 0).permission)).toBe(true);
    expect(at(items, 0).requestID).toBe("q1");
    const want: timeline.Question[] = [
      {
        text: "push してよいですか？",
        header: "push と PR",
        multiSelect: false,
        options: [
          { label: "push する", description: "origin に送る" },
          { label: "やめる", description: "手元に残す" },
        ],
      },
    ];
    expect(at(items, 0).questions).toEqual(want);
    expect(at(items, 0).answers.size).toBe(0);
  });
});

describe("TestBuildQuestionAnswered", () => {
  test("BuildQuestionAnswered", () => {
    const answers = new Map([["push してよいですか？", "push する"]]);
    const items = timeline.build(
      [
        request({ requestID: "q1", toolName: "AskUserQuestion", input: JSON.parse(askInput) }),
        resolved({ requestID: "q1", outcome: timeline.outcomeAllow, answers }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemQuestion]);
    expect(timeline.isPermissionAllowed(at(items, 0).permission)).toBe(true);
    expect(at(items, 0).answers).toEqual(answers);
  });
});

describe("TestBuildQuestionUnparseableFallsBack", () => {
  // JSON でない入力は、値としては文字列のまま渡す
  const tests: [string, unknown][] = [
    ["questions が無い", {}],
    ["questions が空", { questions: [] }],
    ["questions の型が違う", { questions: "push?" }],
    ["質問の文が空", { questions: [{ question: "", options: [] }] }],
    ["JSON でない", "not json"],
    [
      "同じ文の質問が 2 つ",
      {
        questions: [
          { question: "色は？", options: [] },
          { question: "色は？", options: [] },
        ],
      },
    ],
  ];
  for (const [name, input] of tests) {
    test(name, () => {
      const items = timeline.build([request({ requestID: "q1", toolName: "AskUserQuestion", input })], neverLive);
      expect(itemKinds(items)).toEqual([timeline.itemPermission]);
      expect(at(items, 0).toolName).toBe("AskUserQuestion");
    });
  }
  // ほかの道具は同じ形の入力でも permission
  test("Bash は permission", () => {
    const items = timeline.build(
      [request({ requestID: "r1", toolName: "Bash", input: JSON.parse(askInput) })],
      neverLive,
    );
    expect(timeline.isItemPermission(at(items, 0).kind)).toBe(true);
  });
});

describe("TestIsOutgoing", () => {
  const msg = timeline.itemMessage;
  const tests: { name: string; item: timeline.Item; want: boolean }[] = [
    { name: "利用者", item: new timeline.Item({ kind: msg, role: user }), want: true },
    {
      name: "リード",
      item: new timeline.Item({ kind: msg, role: user, from: "lead" }),
      want: true,
    },
    {
      name: "古い記録の orchestrator",
      item: new timeline.Item({ kind: msg, role: user, from: "orchestrator" }),
      want: true,
    },
    { name: "エージェントからの報告", item: new timeline.Item({ kind: msg, role: user, from: "aurora" }), want: false },
    { name: "assistant", item: new timeline.Item({ kind: msg, role: assistant }), want: false },
    { name: "message でない", item: new timeline.Item({ kind: timeline.itemWork, role: user }), want: false },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(tt.item.isOutgoing()).toBe(tt.want);
    });
  }
});

describe("TestBuildCopiesFromAndTo", () => {
  test("BuildCopiesFromAndTo", () => {
    const items = timeline.build([message({ role: user, from: "aurora", to: "x", text: "a" })], neverLive);
    expect(items.length).toBe(1);
    expect(at(items, 0)).toMatchObject({ from: "aurora", to: "x" });
  });
});

describe("TestBuildTurnsWsMsgIntoMessage", () => {
  test("BuildTurnsWsMsgIntoMessage", () => {
    const events = [
      use({ at: t0, toolUseID: "A", toolName: "Read" }),
      use({
        at: after(1),
        toolUseID: "W",
        toolName: timeline.toolWsMsg,
        input: { to: "orchestrator", text: "終わりました" },
      }),
      result({ at: after(2), toolUseID: "W", output: "ok" }),
      use({ at: after(3), toolUseID: "B", toolName: "Bash" }),
    ];
    const items = timeline.build(events, neverLive);
    expect(itemKinds(items)).toEqual([timeline.itemWork, timeline.itemMessage, timeline.itemWork]);
    const m = at(items, 1);
    expect(timeline.isAssistant(m.role)).toBe(true);
    expect(m).toMatchObject({ to: "orchestrator", text: "終わりました", from: "" });
    expect(m.at).toEqual(after(1));
    expect(items.flatMap((i) => i.tools).map((t) => t.id)).not.toContain("W");
  });
});

// 送れなかった ws_msg(アプリが断った、ソケットに届かなかった)は、送った文のまま、送れなかった理由を付ける。
describe("TestBuildMarksFailedWsMsg", () => {
  test("BuildMarksFailedWsMsg", () => {
    const msg = (id: string, text: string) =>
      use({ at: t0, toolUseID: id, toolName: timeline.toolWsMsg, input: { to: "warden-tf", text } });
    const items = timeline.build(
      [
        msg("A", "一つ目"),
        msg("B", "二つ目"),
        msg("C", "三つ目"),
        msg("D", "四つ目"),
        result({ toolUseID: "B", output: "いまの状態ではできません: エージェントへは送れません", isError: true }),
        result({ toolUseID: "A", output: "warden-tf に送りました" }),
        result({ toolUseID: "C", isError: true }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([
      timeline.itemMessage,
      timeline.itemMessage,
      timeline.itemMessage,
      timeline.itemMessage,
    ]);
    const want = ["", "いまの状態ではできません: エージェントへは送れません", "理由は不明です", ""];
    expect(items.map((i) => i.failure)).toEqual(want);
    expect(items.map((i) => i.failed())).toEqual(want.map((w) => w !== ""));
  });
});

describe("TestBuildKeepsUnreadableWsMsgAsWork", () => {
  // 壊れた JSON は値としては文字列のまま渡す。入力が無いときは既定の null
  const tests: [string, Partial<timeline.EventInit>][] = [
    ["壊れた JSON", { input: "{" }],
    ["to が無い", { input: { text: "a" } }],
    ["text が空", { input: { to: "orchestrator", text: "" } }],
    ["入力が無い", {}],
  ];
  for (const [name, init] of tests) {
    test(name, () => {
      const items = timeline.build(
        [
          use({ toolUseID: "W", toolName: timeline.toolWsMsg, ...init }),
          result({ toolUseID: "W", output: "ng", isError: true }),
        ],
        neverLive,
      );
      expect(itemKinds(items)).toEqual([timeline.itemWork]);
      expect(at(items, 0).tools.map((t) => t.done)).toEqual([true]);
    });
  }
});

describe("TestToolLabel", () => {
  const tests: [string, string][] = [
    // 道具の名前は in-process の MCP サーバー tsumugi のもの(定数でなく字面で確かめる)
    ["mcp__tsumugi__ws_spawn", "エージェントを作成"],
    ["mcp__tsumugi__ws_add", "リポジトリを追加"],
    ["mcp__tsumugi__ws_ls", "エージェントの一覧"],
    ["mcp__tsumugi__ws_branch", "ブランチを作成"],
    ["mcp__tsumugi__ws_msg", "メッセージを送信"],
    ["Bash", "Bash"],
    ["mcp__plugin_other_x__ws_spawn", "mcp__plugin_other_x__ws_spawn"],
    // 前の版のプラグインの MCP サーバーの名前は、もう ws の道具ではない
    ["mcp__plugin_tsumugi_ws__ws_msg", "mcp__plugin_tsumugi_ws__ws_msg"],
  ];
  for (const [name, want] of tests) {
    test(name, () => {
      expect(new timeline.Tool({ name }).label()).toBe(want);
    });
  }
});

// リードの会話では、エージェントを作った指示、送った文、届いた文を、吹き出しにせず作業の行にする。
describe("TestBuildLeadFoldsRelay", () => {
  test("BuildLeadFoldsRelay", () => {
    const items = timeline.buildLead(
      [
        use({
          at: t0,
          toolUseID: "S",
          toolName: timeline.toolWsSpawn,
          input: { repo: "aurora", instruction: "目的: 調べる\n報告: ws_msg で" },
        }),
        result({ toolUseID: "S", output: "aurora" }),
        use({
          at: after(1),
          toolUseID: "W",
          toolName: timeline.toolWsMsg,
          input: { to: "aurora", text: "追加です\n読むだけ" },
        }),
        result({ toolUseID: "W", output: "aurora に送りました" }),
        message({ at: after(2), role: user, from: "aurora", text: "【報告】\n終わりました" }),
        message({ at: after(3), role: user, from: "warden-tf", text: "【報告】二つ目" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemWork]);
    const tools = at(items, 0).tools;
    expect(tools.map((t) => ({ peer: t.peer, text: t.text, label: t.label(), done: t.done }))).toEqual([
      { peer: "aurora", text: "目的: 調べる\n報告: ws_msg で", label: "エージェントを作成", done: true },
      { peer: "aurora", text: "追加です\n読むだけ", label: "メッセージを送信", done: true },
      { peer: "aurora", text: "【報告】\n終わりました", label: "メッセージを受信", done: true },
      { peer: "warden-tf", text: "【報告】二つ目", label: "メッセージを受信", done: true },
    ]);
    const ids = tools.map((t) => t.id);
    expect(ids).not.toContain("");
    expect(new Set(ids).size).toBe(ids.length);
    expect(at(tools, 1).output).toBe("aurora に送りました");
  });
});

test("ws_spawn の行の相手は、表示名があれば表示名", () => {
  const input = { repo: "aurora", title: "ログインの修正", instruction: "直して" };
  const items = timeline.buildLead([use({ toolUseID: "S", toolName: timeline.toolWsSpawn, input })], neverLive);
  expect(at(at(items, 0).tools, 0).peer).toBe("ログインの修正");
});

// 利用者がエージェントに直接書いた文の写しは、リードの会話に出さない(CLI には知らせる)。
describe("TestBuildLeadDropsUserNotice", () => {
  test("BuildLeadDropsUserNotice", () => {
    const items = timeline.buildLead(
      [
        message({ role: user, to: "aurora", text: "止めて" }),
        message({ role: user, text: "まとめて" }),
        message({ role: assistant, text: "はい" }),
      ],
      neverLive,
    );
    expect(items.map((i) => i.text)).toEqual(["まとめて", "はい"]);
  });
});

// 送れなかった ws_msg は、作業の行のまま失敗として残る(画面は作業をたたんでいても失敗を見せる)。
describe("TestBuildLeadKeepsFailedSend", () => {
  test("BuildLeadKeepsFailedSend", () => {
    const items = timeline.buildLead(
      [
        use({ toolUseID: "W", toolName: timeline.toolWsMsg, input: { to: "aurora", text: "a" } }),
        result({ toolUseID: "W", output: "いまの状態ではできません", isError: true }),
      ],
      neverLive,
    );
    expect(items.length).toBe(1);
    expect(at(items, 0).tools.length).toBe(1);
    expect(at(at(items, 0).tools, 0)).toMatchObject({
      isError: true,
      output: "いまの状態ではできません",
      peer: "aurora",
    });
  });
});

// 実機の並び(2026-12-21): 許可確認を待つ間に報告が届き、許可のあとで Bash の結果が来る。
describe("TestBuildLeadRealOrder", () => {
  test("BuildLeadRealOrder", () => {
    const items = timeline.buildLead(
      [
        message({ role: user, text: "コミット数も" }),
        use({ toolUseID: "W1", toolName: timeline.toolWsMsg, input: { to: "a", text: "数えて" } }),
        result({ toolUseID: "W1", output: "a に送りました" }),
        use({ toolUseID: "B", toolName: "Bash", input: { command: "for r in a b; do git -C $r log; done" } }),
        request({ requestID: "R", toolName: "Bash" }),
        message({ role: user, from: "a", text: "0 件" }),
        message({ role: user, from: "b", text: "0 件" }),
        resolved({ requestID: "R", outcome: timeline.outcomeAllow }),
        result({ toolUseID: "B", output: "a total=0" }),
        message({ role: assistant, text: "両方 0 件でした" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([
      timeline.itemMessage,
      timeline.itemWork,
      timeline.itemPermission,
      timeline.itemWork,
      timeline.itemMessage,
    ]);
    expect(at(at(items, 1).tools, 1)).toMatchObject({ id: "B", done: true, output: "a total=0" });
    expect(at(items, 3).tools.map((t) => t.peer)).toEqual(["a", "b"]);
  });
});

// リードの会話では、アプリからの知らせ(引き継ぎなど)を吹き出しにせず、作業の「アプリからの知らせ」の行にする。
describe("TestBuildLeadFoldsHandoff", () => {
  test("BuildLeadFoldsHandoff", () => {
    const items = timeline.buildLead(
      [
        message({ role: user, from: timeline.fromApp, text: "引き継ぎの本文", at: t0 }),
        message({ role: user, text: "お願いします", at: t0 }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemWork, timeline.itemMessage]);
    expect(at(items, 0).tools.length).toBe(1);
    const tool = at(at(items, 0).tools, 0);
    expect(tool).toMatchObject({
      name: timeline.toolHandoff,
      text: "引き継ぎの本文",
      peer: "",
      done: true,
      id: "handoff:0",
    });
    expect(tool.label()).toBe("アプリからの知らせ");
    expect(at(items, 1)).toMatchObject({ from: "", text: "お願いします" });
  });
});

// エージェントの会話では、アプリからの知らせは message の項目のまま(画面が案内として出す)。受け取る側なので右には出さない。
describe("TestBuildKeepsAppNotice", () => {
  test("BuildKeepsAppNotice", () => {
    const items = timeline.build(
      [message({ role: user, from: timeline.fromApp, text: "リードが付きました" })],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemMessage]);
    expect(at(items, 0).from).toBe(timeline.fromApp);
    expect(at(items, 0).isOutgoing()).toBe(false);
  });
});

// 利用者に向けた知らせは、リードの会話でも作業にたたまない(たたむと気づけない)。
describe("TestBuildLeadShowsNoticeToUser", () => {
  test("BuildLeadShowsNoticeToUser", () => {
    const items = timeline.buildLead(
      [message({ role: user, from: timeline.fromAppToUser, text: timeline.sessionRestarted })],
      neverLive,
    );
    expect(itemKinds(items)).toEqual([timeline.itemMessage]);
    expect(at(items, 0).from).toBe(timeline.fromAppToUser);
    expect(at(items, 0).isOutgoing()).toBe(false);
  });
});
