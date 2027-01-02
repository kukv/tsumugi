import { describe, expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import { ValidationError } from "../errors";
import * as timeline from "./timeline";

const t0 = new Date(Date.UTC(2026, 11, 20, 10, 0, 0));
const after = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

const neverLive = () => false;

const { event: ev, open } = timelinetest;
type Init<K extends timeline.Kind> = Omit<Parameters<typeof ev<K>>[0], "kind">;
const use = (init: Init<"tool_use">) => ev({ kind: "tool_use", ...init });
const result = (init: Init<"tool_result">) => ev({ kind: "tool_result", ...init });
const message = (init: Init<"message">) => ev({ kind: "message", ...init });
const request = (init: Init<"permission_request">) => ev({ kind: "permission_request", ...init });
const resolved = (init: Init<"permission_resolved">) => ev({ kind: "permission_resolved", ...init });
// 組んだ項目を、種類で絞らずに読めるようにする
const build = (...args: Parameters<typeof timeline.build>) => open(timeline.build(...args));
const buildLead = (...args: Parameters<typeof timeline.buildLead>) => open(timeline.buildLead(...args));
const user = "user";
const assistant = "assistant";

// xs[i]。範囲の外なら落とす
function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`index ${i} out of range`);
  return x;
}

// i 番目の項目の道具
const toolsOf = (items: readonly timelinetest.Open<timeline.Item>[], i: number) => at(items, i).tools ?? [];

const itemKinds = (items: readonly timeline.Item[]) => items.map((i) => i.kind);

describe("TestBuildGroupsWork", () => {
  test("BuildGroupsWork", () => {
    const events = [
      use({ at: t0, toolUseID: "A", toolName: "Read", input: { a: 1 } }),
      use({ at: after(1), toolUseID: "B", toolName: "Bash" }),
      result({ at: after(2), toolUseID: "B", output: "out-B" }),
      result({ at: after(3), toolUseID: "A", output: "out-A", isError: true }),
    ];
    const items = build(events, neverLive);
    expect(itemKinds(items)).toEqual(["work"]);
    const tools = toolsOf(items, 0);
    expect(tools.map((t) => t.id)).toEqual(["A", "B"]);
    expect(at(tools, 0)).toMatchObject({ done: true, output: "out-A", isError: true });
    expect(at(tools, 1)).toMatchObject({ done: true, output: "out-B", isError: false });
    expect(at(items, 0).at).toEqual(t0);
  });
});

describe("TestBuildDropsOrphanResult", () => {
  test("BuildDropsOrphanResult", () => {
    const items = build([use({ toolUseID: "A" }), result({ toolUseID: "X", output: "?" })], neverLive);
    expect(items.length).toBe(1);
    expect(toolsOf(items, 0).length).toBe(1);
    expect(at(toolsOf(items, 0), 0).done).toBe(false);
  });
});

describe("TestBuildMessageSplitsWork", () => {
  test("BuildMessageSplitsWork", () => {
    const items = build(
      [use({ toolUseID: "A" }), message({ role: assistant, text: "hi" }), use({ toolUseID: "B" })],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["work", "message", "work"]);
    expect(at(items, 1).role === "assistant").toBe(true);
    expect(at(items, 1).text).toBe("hi");
  });
});

describe("TestBuildPermissionStatus", () => {
  test("BuildPermissionStatus", () => {
    const req = (id: string) => request({ requestID: id, toolName: "Bash", input: {} });
    const events = [
      req("r1"),
      resolved({ requestID: "r1", outcome: "allow" }),
      req("r2"),
      req("r3"),
      resolved({ requestID: "r4", outcome: "deny" }),
      req("r4"), // 解決はこの前にあるので対象外
    ];
    const items = build(events, (id) => id === "r2");
    expect(items.map((i) => i.permission)).toEqual(["allow", "pending", "expired", "expired"]);
    expect(at(items, 0).toolName).toBe("Bash");
    expect(at(items, 0).requestID).toBe("r1");
  });
});

describe("TestBuildResolvedDeny", () => {
  test("BuildResolvedDeny", () => {
    const items = build([request({ requestID: "r" }), resolved({ requestID: "r", outcome: "deny" })], () => true);
    expect(items.length).toBe(1);
    expect(at(items, 0).permission === "deny").toBe(true);
  });
});

describe("TestBuildTurnEnd", () => {
  test("BuildTurnEnd", () => {
    const items = build(
      [
        ev({ kind: "session", sessionID: "s" }),
        ev({ kind: "turn_end", text: "ok" }),
        ev({ kind: "turn_end", text: "boom", isError: true }),
        ev({ kind: "error", text: "bad" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["error", "error"]);
    expect(items.map((i) => i.text)).toEqual(["boom", "bad"]);
  });
});

describe("TestBuildEmptyIsNonNil", () => {
  test("BuildEmptyIsNonNil", () => {
    expect(build([], neverLive)).toEqual([]);
    const items = build([use({ toolUseID: "A" })], neverLive);
    expect(Array.isArray(toolsOf(items, 0))).toBe(true);
  });
});

describe("TestParseKind", () => {
  test("ParseKind", () => {
    expect(timeline.parseKind("tool_use") === "tool_use").toBe(true);
    expect(() => timeline.parseKind("nope")).toThrow(ValidationError);
    expect(() => timeline.parseKind("nope")).toThrow('入力が正しくありません: 記録の種類 "nope" が正しくありません');
  });
});

describe("TestBuildResultAttachesToClosedWork", () => {
  test("BuildResultAttachesToClosedWork", () => {
    const items = build(
      [
        use({ toolUseID: "A" }),
        request({ requestID: "r" }),
        resolved({ requestID: "r", outcome: "allow" }),
        result({ toolUseID: "A", output: "out-A" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["work", "permission"]);
    expect(at(toolsOf(items, 0), 0)).toMatchObject({ done: true, output: "out-A" });
  });
});

// askInput は手動の確認で届いた AskUserQuestion の入力と同じ形。
const askInput = `{"questions":[{"question":"push してよいですか？","header":"push と PR","multiSelect":false,"options":[{"label":"push する","description":"origin に送る"},{"label":"やめる","description":"手元に残す"}]}]}`;

describe("TestBuildQuestion", () => {
  test("BuildQuestion", () => {
    const items = build(
      [request({ at: t0, requestID: "q1", toolName: "AskUserQuestion", input: JSON.parse(askInput) })],
      () => true,
    );
    expect(itemKinds(items)).toEqual(["question"]);
    expect(at(items, 0).permission === "pending").toBe(true);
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
    expect(at(items, 0).answers).toBeUndefined();
  });
});

describe("TestBuildQuestionAnswered", () => {
  test("BuildQuestionAnswered", () => {
    const answers = new Map([["push してよいですか？", "push する"]]);
    const items = build(
      [
        request({ requestID: "q1", toolName: "AskUserQuestion", input: JSON.parse(askInput) }),
        resolved({ requestID: "q1", outcome: "allow", answers }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["question"]);
    expect(at(items, 0).permission === "allow").toBe(true);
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
      const items = build([request({ requestID: "q1", toolName: "AskUserQuestion", input })], neverLive);
      expect(itemKinds(items)).toEqual(["permission"]);
      expect(at(items, 0).toolName).toBe("AskUserQuestion");
    });
  }
  // ほかの道具は同じ形の入力でも permission
  test("Bash は permission", () => {
    const items = build([request({ requestID: "r1", toolName: "Bash", input: JSON.parse(askInput) })], neverLive);
    expect(at(items, 0).kind === "permission").toBe(true);
  });
});

describe("TestIsOutgoing", () => {
  const tests: { name: string; item: Pick<timeline.MessageItem, "role" | "from">; want: boolean }[] = [
    { name: "利用者", item: { role: user }, want: true },
    { name: "リード", item: { role: user, from: "lead" }, want: true },
    { name: "古い記録の orchestrator", item: { role: user, from: "orchestrator" }, want: true },
    { name: "エージェントからの報告", item: { role: user, from: "aurora" }, want: false },
    { name: "assistant", item: { role: assistant }, want: false },
    { name: "話し手の無い古い記録", item: { role: undefined }, want: false },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(timeline.isOutgoing({ kind: "message", at: t0, text: "", rewritable: false, ...tt.item })).toBe(tt.want);
    });
  }
});

describe("TestBuildCopiesFromAndTo", () => {
  test("BuildCopiesFromAndTo", () => {
    const items = build([message({ role: user, from: "aurora", to: "x", text: "a" })], neverLive);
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
    const items = build(events, neverLive);
    expect(itemKinds(items)).toEqual(["work", "message", "work"]);
    const m = at(items, 1);
    expect(m.role === "assistant").toBe(true);
    expect(m).toMatchObject({ to: "orchestrator", text: "終わりました" });
    expect(m.from).toBeUndefined();
    expect(m.at).toEqual(after(1));
    expect(items.flatMap((i) => i.tools ?? []).map((t) => t.id)).not.toContain("W");
  });
});

// 送れなかった ws_msg(アプリが断った、ソケットに届かなかった)は、送った文のまま、送れなかった理由を付ける。
describe("TestBuildMarksFailedWsMsg", () => {
  test("BuildMarksFailedWsMsg", () => {
    const msg = (id: string, text: string) =>
      use({ at: t0, toolUseID: id, toolName: timeline.toolWsMsg, input: { to: "warden-tf", text } });
    const items = build(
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
    expect(itemKinds(items)).toEqual(["message", "message", "message", "message"]);
    const want = [undefined, "いまの状態ではできません: エージェントへは送れません", "理由は不明です", undefined];
    expect(items.map((i) => i.failure)).toEqual(want);
  });
});

describe("TestBuildKeepsUnreadableWsMsgAsWork", () => {
  // 壊れた JSON は値としては文字列のまま渡す。入力が無いときは undefined
  const tests: [string, Init<"tool_use">][] = [
    ["壊れた JSON", { input: "{" }],
    ["to が無い", { input: { text: "a" } }],
    ["text が空", { input: { to: "orchestrator", text: "" } }],
    ["入力が無い", {}],
  ];
  for (const [name, init] of tests) {
    test(name, () => {
      const items = build(
        [
          use({ toolUseID: "W", toolName: timeline.toolWsMsg, ...init }),
          result({ toolUseID: "W", output: "ng", isError: true }),
        ],
        neverLive,
      );
      expect(itemKinds(items)).toEqual(["work"]);
      expect(toolsOf(items, 0).map((t) => t.done)).toEqual([true]);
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
    const items = buildLead(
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
    expect(itemKinds(items)).toEqual(["work"]);
    const tools = toolsOf(items, 0);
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
  const items = buildLead([use({ toolUseID: "S", toolName: timeline.toolWsSpawn, input })], neverLive);
  expect(at(toolsOf(items, 0), 0).peer).toBe("ログインの修正");
});

// 利用者がエージェントに直接書いた文の写しは、リードの会話に出さない(CLI には知らせる)。
describe("TestBuildLeadDropsUserNotice", () => {
  test("BuildLeadDropsUserNotice", () => {
    const items = buildLead(
      [
        message({ role: user, to: "aurora", text: "止めて" }),
        message({ role: user, to: "aurora", via: "居間の PC", text: "届いた写し" }),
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
    const items = buildLead(
      [
        use({ toolUseID: "W", toolName: timeline.toolWsMsg, input: { to: "aurora", text: "a" } }),
        result({ toolUseID: "W", output: "いまの状態ではできません", isError: true }),
      ],
      neverLive,
    );
    expect(items.length).toBe(1);
    expect(toolsOf(items, 0).length).toBe(1);
    expect(at(toolsOf(items, 0), 0)).toMatchObject({
      isError: true,
      output: "いまの状態ではできません",
      peer: "aurora",
    });
  });
});

// 実機の並び(2026-12-21): 許可確認を待つ間に報告が届き、許可のあとで Bash の結果が来る。
describe("TestBuildLeadRealOrder", () => {
  test("BuildLeadRealOrder", () => {
    const items = buildLead(
      [
        message({ role: user, text: "コミット数も" }),
        use({ toolUseID: "W1", toolName: timeline.toolWsMsg, input: { to: "a", text: "数えて" } }),
        result({ toolUseID: "W1", output: "a に送りました" }),
        use({ toolUseID: "B", toolName: "Bash", input: { command: "for r in a b; do git -C $r log; done" } }),
        request({ requestID: "R", toolName: "Bash" }),
        message({ role: user, from: "a", text: "0 件" }),
        message({ role: user, from: "b", text: "0 件" }),
        resolved({ requestID: "R", outcome: "allow" }),
        result({ toolUseID: "B", output: "a total=0" }),
        message({ role: assistant, text: "両方 0 件でした" }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["message", "work", "permission", "work", "message"]);
    expect(at(toolsOf(items, 1), 1)).toMatchObject({ id: "B", done: true, output: "a total=0" });
    expect(toolsOf(items, 3).map((t) => t.peer)).toEqual(["a", "b"]);
  });
});

// リードの会話では、アプリからの知らせ(引き継ぎなど)を吹き出しにせず、作業の「アプリからの知らせ」の行にする。
describe("TestBuildLeadFoldsHandoff", () => {
  test("BuildLeadFoldsHandoff", () => {
    const items = buildLead(
      [
        message({ role: user, from: timeline.fromApp, text: "引き継ぎの本文", at: t0 }),
        message({ role: user, text: "お願いします", at: t0 }),
      ],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["work", "message"]);
    expect(toolsOf(items, 0).length).toBe(1);
    const tool = at(toolsOf(items, 0), 0);
    expect(tool).toMatchObject({
      name: timeline.toolHandoff,
      text: "引き継ぎの本文",
      peer: "",
      done: true,
      id: "handoff:0",
    });
    expect(tool.label()).toBe("アプリからの知らせ");
    expect(at(items, 1)).toMatchObject({ from: undefined, text: "お願いします" });
  });
});

// エージェントの会話では、アプリからの知らせは message の項目のまま(画面が案内として出す)。受け取る側なので右には出さない。
describe("TestBuildKeepsAppNotice", () => {
  test("BuildKeepsAppNotice", () => {
    const items = build([message({ role: user, from: timeline.fromApp, text: "リードが付きました" })], neverLive);
    expect(itemKinds(items)).toEqual(["message"]);
    expect(at(items, 0).from).toBe(timeline.fromApp);
    expect(items.map((i) => i.kind === "message" && timeline.isOutgoing(i))).toEqual([false]);
  });
});

// 利用者に向けた知らせは、リードの会話でも作業にたたまない(たたむと気づけない)。
describe("TestBuildLeadShowsNoticeToUser", () => {
  test("BuildLeadShowsNoticeToUser", () => {
    const items = buildLead(
      [message({ role: user, from: timeline.fromAppToUser, text: timeline.sessionRestarted("claude") })],
      neverLive,
    );
    expect(itemKinds(items)).toEqual(["message"]);
    expect(at(items, 0).from).toBe(timeline.fromAppToUser);
    expect(items.map((i) => i.kind === "message" && timeline.isOutgoing(i))).toEqual([false]);
  });
});

test("別の PC から届いた文は、リードの会話でも、送った PC の名前が付いた自分の吹き出しになる", () => {
  const ev = { kind: "message", at: t0, role: "user", text: "やあ", via: "居間の PC" } as const;
  for (const items of [build([ev], neverLive), buildLead([ev], neverLive)]) {
    expect(items).toMatchObject([{ kind: "message", text: "やあ", via: "居間の PC" }]);
    expect(items.map((i) => i.kind === "message" && timeline.isOutgoing(i))).toEqual([true]);
  }
});
