import { describe, expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import * as timeline from "./timeline";

// 利用者の発言。名前を ID と本文にする
const U = (id: string) => timelinetest.event({ kind: "message", role: "user", text: id, messageID: id });
const old = (text: string) => timelinetest.event({ kind: "message", role: "user", text });
const from = (name: string, text: string) => timelinetest.event({ kind: "message", role: "user", from: name, text });
const copy = (to: string, text: string) => timelinetest.event({ kind: "message", role: "user", to, text });
// エージェントの応答と道具の呼び出し。response を書かなければ、1 つずつ別の応答にする
const A = (id: string, response = id) =>
  timelinetest.event({
    kind: "message",
    role: "assistant",
    text: id,
    messageID: id || undefined,
    responseID: response || undefined,
  });
const T = (id: string, response = id) =>
  timelinetest.event({
    kind: "tool_use",
    toolName: "Bash",
    toolUseID: id,
    messageID: id || undefined,
    responseID: response || undefined,
  });
const R = (id: string) => timelinetest.event({ kind: "tool_result", toolUseID: id, messageID: id || undefined });
const S = (id: string) => timelinetest.event({ kind: "session", sessionID: id });
const E = timelinetest.event({ kind: "turn_end" });
const C = timelinetest.event({ kind: "compacted" });
const W = (id: string, resumeAt: string) =>
  timelinetest.event({ kind: "rewrite", messageID: id, resumeAt: resumeAt || undefined });
const restarted = from(timeline.fromAppToUser, timeline.sessionRestarted("claude"));

// 記録を読める名前にする
const names = (evs: readonly timeline.Event[]) =>
  timelinetest.open(evs).map((e) => (e.kind === "message" ? e.text : e.messageID || e.sessionID || e.kind));
const pointsOf = (evs: readonly timeline.Event[], session: string) =>
  Object.fromEntries(timeline.rewritable(evs, session));

function mustResume(evs: readonly timeline.Event[]) {
  const r = timeline.resumption(evs);
  if (r === undefined) throw new Error("resumption がありません");
  return { resumeAt: r.resumeAt, dropped: names(r.dropped), resend: names(r.resend) };
}

describe("TestCurrent", () => {
  const base = [U("U1"), S("S1"), A("A1"), E];
  test("書き直した発言から書き直しの記録までを除く", () => {
    expect(timeline.current([...base, U("U2"), A("A2"), E, W("U2", "A1")])).toEqual(base);
    expect(names(timeline.current([...base, U("U2"), W("U2", "A1"), U("U3")]))).toEqual([...names(base), "U3"]);
  });
  test("書き直しを 2 回", () => {
    const evs = [...base, U("U2"), A("A2"), E, W("U2", "A1"), U("U3"), A("A3"), W("U1", ""), U("U4")];
    expect(names(timeline.current(evs))).toEqual(["U4"]);
  });
  test("書き直しが無ければそのまま", () => {
    expect(timeline.current(base)).toEqual(base);
  });
});

describe("TestRewritable", () => {
  const tests: { name: string; evs: timeline.Event[]; session: string; want: Record<string, string> }[] = [
    {
      name: "直前の記録に戻る",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), A("A2"), E],
      session: "S1",
      want: { U1: "", U2: "A1" },
    },
    {
      name: "書き直したあとの発言も書き直せる",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), A("A2"), E, W("U2", "A1"), U("U3"), S("S1"), A("A3")],
      session: "S1",
      want: { U1: "", U3: "A1" },
    },
    { name: "応答がまだ無い", evs: [U("U1"), U("U2")], session: "", want: { U1: "", U2: "" } },
    {
      name: "道具の結果に戻る",
      evs: [U("U1"), S("S1"), T("T1"), R("R1"), U("U2")],
      session: "S1",
      want: { U1: "", U2: "R1" },
    },
    {
      name: "始め直す前の記録には戻れない",
      evs: [U("U1"), S("S1"), A("A1"), E, restarted, U("U2"), S("S2"), A("A2"), E, U("U3")],
      session: "S2",
      want: { U1: "", U3: "A2" },
    },
    { name: "ID の無い発言", evs: [old("U0")], session: "", want: {} },
    {
      name: "戻り先の ID が無い",
      evs: [old("U0"), S("S1"), A(""), E, U("U1")],
      session: "S1",
      want: {},
    },
    { name: "ほかの相手の発言と写し", evs: [from("lead", "x"), copy("web", "y")], session: "", want: {} },
    {
      name: "圧縮より前の発言と、圧縮のあとの応答より前の発言は書き直せない",
      evs: [
        U("U1"),
        S("S1"),
        A("A1"),
        E,
        U("U2"),
        A("A2"),
        E,
        U("/compact"),
        C,
        S("S1"),
        E,
        U("U3"),
        A("A3"),
        E,
        U("U4"),
      ],
      session: "S1",
      want: { U4: "A3" },
    },
    {
      name: "圧縮の直後で、まだ応答が無い",
      evs: [U("U1"), S("S1"), A("A1"), E, U("/compact"), C, S("S1"), E, U("U2")],
      session: "S1",
      want: {},
    },
    {
      name: "作業の途中の自動の圧縮",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), R("R1"), C, U("U3"), T("T2"), U("U4"), R("R2"), A("A1"), E, U("U5")],
      session: "S1",
      want: { U4: "T2", U5: "A1" },
    },
    {
      name: "圧縮が 2 回",
      evs: [U("U1"), S("S1"), A("A1"), E, C, U("U2"), A("A2"), E, U("U3"), A("A3"), E, C, U("U4"), A("A4"), E, U("U5")],
      session: "S1",
      want: { U5: "A4" },
    },
    {
      name: "圧縮のあとに始め直した",
      evs: [U("U1"), S("S1"), A("A1"), E, C, U("U2"), restarted, S("S2"), A("A2"), E, U("U3")],
      session: "S2",
      want: { U3: "A2" },
    },
    {
      name: "圧縮が書き直しで消えた範囲にある",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), T("T1"), C, A("A2"), E, W("U2", "A1"), U("U3"), S("S1"), A("A3"), E],
      session: "S1",
      want: { U1: "", U3: "A1" },
    },
    {
      name: "書き直したあとに圧縮された",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), A("A2"), E, W("U2", "A1"), U("U3"), S("S1"), C, A("A3"), E, U("U4")],
      session: "S1",
      want: { U4: "A3" },
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(pointsOf(tt.evs, tt.session)).toEqual(tt.want);
    });
  }
});

describe("TestBeforeCompaction", () => {
  test("圧縮のせいで書き直せない発言だけ", () => {
    const evs = [U("U1"), S("S1"), A("A1"), E, C, U("U2"), A("A2"), E, U("U3")];
    const all = ["U1", "U2", "U3", "無い"];
    expect(all.filter((id) => timeline.beforeCompaction(evs, id))).toEqual(["U1", "U2"]);
    expect(all.filter((id) => timeline.beforeCompaction(evs.slice(0, 4), id))).toEqual([]);
  });
});

describe("TestResumption", () => {
  const rewritten = [U("U1"), S("S1"), A("A1"), E, U("U2"), A("A2"), E, W("U2", "A1")];
  test("応答の ID が残るまで続ける", () => {
    expect(mustResume(rewritten)).toEqual({ resumeAt: "A1", dropped: ["U2", "A2", "turn_end"], resend: [] });
    expect(mustResume([...rewritten, U("U3")]).resend).toEqual(["U3"]);
    expect(mustResume([...rewritten, U("U3"), S("S1")]).resend).toEqual(["U3"]);
    expect(timeline.resumption([...rewritten, U("U3"), S("S1"), A("A3")])).toBeUndefined();
    expect(timeline.resumption([...rewritten, U("U3"), restarted])).toBeUndefined();
    expect(timeline.resumption([U("U1"), A("A1")])).toBeUndefined();
  });
  test("エラーの記録は、済んだことにしない", () => {
    const failed = timelinetest.event({ kind: "error", text: "失敗" });
    expect(mustResume([...rewritten, U("U3"), failed]).resend).toEqual(["U3"]);
  });
  test("書き直しのあとに圧縮されたら、戻らずに続きから送る", () => {
    const r = timeline.resumption([...rewritten, U("U3"), C]);
    expect(r !== undefined && { ...r, resend: names(r.resend) }).toEqual({
      rewound: false,
      dropped: [],
      resend: ["U3"],
    });
    expect(timeline.resumption([...rewritten, U("U3"), C, A("A3")])).toBeUndefined();
  });
  test("サブエージェントの記録は、済んだことにしない", () => {
    expect(timeline.resumption([...rewritten, U("U3"), T("")])).toBeDefined();
  });

  const resends: { name: string; evs: timeline.Event[]; want: string[] }[] = [
    { name: "続けて送った 2 通", evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), U("U3"), W("U3", "A1")], want: ["U2"] },
    {
      name: "作業中に送った",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), R("R1"), U("U3"), W("U3", "R1")],
      want: ["U2"],
    },
    {
      name: "道具の区切りのあとに応答がある",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), R("R1"), A("A1"), E, U("U3"), W("U3", "A1")],
      want: [],
    },
    { name: "新しいセッション", evs: [U("U1"), U("U2"), W("U2", "")], want: ["U1"] },
    {
      name: "前の発言がまだ読まれていないかもしれない",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), A("A1"), E, U("U3"), A("A2"), U("U4"), W("U4", "A2")],
      want: ["U3"],
    },
    {
      name: "サブエージェントの道具の結果は区切りにしない",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), R(""), T("T2"), U("U3"), W("U3", "T2")],
      want: ["U2"],
    },
    {
      name: "始め直しの直後は要約を先に読む",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), restarted, S("S2"), A("A2"), U("U3"), W("U3", "A2")],
      want: ["U2"],
    },
    {
      name: "知らせを先に読んだ応答は、書き直した発言への返事と言い切れない",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), T("T2"), W("U2", "A1"), U("U3"), A("A3"), U("U4"), W("U4", "A3")],
      want: ["U3"],
    },
    {
      name: "知らせも送り直しも無ければ、書き直した発言への返事",
      evs: [...rewritten, U("U3"), A("A3"), E, U("U4"), W("U4", "A3")],
      want: [],
    },
    {
      name: "送り直した発言も、読まれるまで送り直す",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), U("U3"), W("U3", "A1"), U("U4"), A("A4"), U("U5"), W("U5", "A4")],
      want: ["U2", "U4"],
    },
    {
      name: "ほかの相手の発言と写しも送り直す",
      evs: [U("U1"), S("S1"), T("T1"), from("web", "報告"), copy("web", "写し"), U("U2"), W("U2", "T1")],
      want: ["報告", "写し"],
    },
    {
      name: "応答の無いターン(/compact や中断)のあとの発言は、次の応答で読まれている",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), E, U("U3"), S("S1"), A("A3"), E, U("U4"), W("U4", "A3")],
      want: [],
    },
    {
      name: "応答の無いターンの発言そのものは、あとに応答が無ければ送り直す",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), S("S1"), E, U("U3"), W("U3", "A1")],
      want: ["U2"],
    },
    {
      name: "ターンの途中で止まったあとの発言は、次に始まったターンで読まれている",
      evs: [U("U1"), S("S1"), T("T1"), U("U2"), S("S1"), A("A2"), E, U("U3"), W("U3", "A2")],
      want: [],
    },
    {
      name: "ターンの途中で送った発言は、応答の無いターンのあとでも、読まれたと言い切れない",
      evs: [U("U1"), S("S1"), A("A1"), E, U("U2"), U("U3"), E, U("U4"), A("A4"), U("U5"), W("U5", "A4")],
      want: ["U4"],
    },
    { name: "利用者への知らせは送り直さない", evs: [U("U1"), restarted, U("U2"), W("U2", "")], want: ["U1"] },
  ];
  for (const tt of resends) {
    test(`送り直す: ${tt.name}`, () => {
      expect(mustResume(tt.evs).resend).toEqual(tt.want);
    });
  }

  // 道具を並列に呼ぶと、応答の続きが、先に終わった道具の結果のあとに来る。続きは、途中で送った発言を読んでいない
  describe("道具を並列に呼んでいる間に送った発言は、新しい応答まで読まれたとみなさない", () => {
    const orders: { name: string; evs: timeline.Event[]; unread: string[]; read: string[] }[] = [
      {
        name: "呼び出しの途中",
        evs: [T("T1", "a"), U("U2"), R("R1"), T("T2", "a"), T("T3", "a"), R("R3"), R("R2"), A("A1", "b"), E],
        unread: ["R1", "T2", "T3", "R3", "R2"],
        read: ["A1"],
      },
      {
        name: "全部が動作中",
        evs: [T("T1", "a"), T("T2", "a"), T("T3", "a"), U("U2"), R("R1"), R("R2"), R("R3"), A("A1", "b"), E],
        unread: ["R1", "R2", "R3"],
        read: ["A1"],
      },
      {
        name: "1 つ終わった直後",
        evs: [T("T1", "a"), T("T2", "a"), T("T3", "a"), R("R1"), U("U2"), R("R2"), R("R3"), A("A1", "b"), E],
        unread: ["R2", "R3"],
        read: ["A1"],
      },
      {
        name: "応答の最初の記録より前に送った",
        evs: [T("T0", "z"), R("R0"), U("U2"), T("T1", "a"), R("R1"), T("T2", "a"), R("R2"), T("T3", "b")],
        unread: ["T1", "R1", "T2", "R2"],
        read: ["T3"],
      },
      {
        name: "応答の ID が無い",
        evs: [T("T1", ""), U("U2"), R("R1"), T("T2", ""), R("R2"), A("A1", ""), E, S("S1"), A("A2", "")],
        unread: ["R1", "T2", "R2", "A1"],
        read: ["A2"],
      },
    ];
    for (const tt of orders) {
      test(tt.name, () => {
        const evs = [U("U1"), S("S1"), ...tt.evs];
        // その記録の直後に次の発言を送って書き直したときと、あとから戻ったときの両方
        const resendAt = (point: string) => {
          const at = timelinetest.open(evs).findIndex((e) => e.messageID === point);
          const now = mustResume([...evs.slice(0, at + 1), U("U3"), W("U3", point)]).resend;
          const later = mustResume([...evs.slice(0, at + 1), U("U3"), ...evs.slice(at + 1), W("U3", point)]).resend;
          expect(later).toEqual(now);
          return now;
        };
        for (const point of tt.unread) expect([point, resendAt(point)]).toEqual([point, ["U2"]]);
        for (const point of tt.read) expect([point, resendAt(point)]).toEqual([point, []]);
      });
    }
    test("答え終わったあとの発言まで、送り直し続けない", () => {
      const first = orders[0]?.evs ?? [];
      const evs = [U("U1"), S("S1"), ...first, U("U3"), S("S1"), A("A3"), E, U("U4"), W("U4", "A3")];
      expect(mustResume(evs).resend).toEqual([]);
    });
  });

  test("知らせへの返事だけが残ったら、戻らずに、読まれていない新しい発言を送り直す", () => {
    const evs = [
      U("U1"),
      S("S1"),
      A("A1"),
      E,
      U("U2"),
      T("T1"),
      R("R1"),
      A("A2"),
      E,
      W("U2", "A1"),
      U("U3"),
      A("了解"),
    ];
    for (const after of [[], [E], [E, U("U4")]]) {
      const r = timeline.resumption([...evs, ...after]);
      if (r === undefined) throw new Error("resumption がありません");
      expect({ ...r, resend: names(r.resend) }).toEqual({
        rewound: false,
        dropped: [],
        resend: ["U3"],
      });
    }
    expect(timeline.resumption([...evs, E, A("A3")])).toBeUndefined();
    expect(timeline.resumption([...evs, restarted])).toBeUndefined();
  });
  test("戻り先より後で消えた分は、前の書き直しで消えた分も入る", () => {
    const evs = [U("U1"), S("S1"), A("A1"), E, U("U2"), T("T2"), W("U2", "A1"), U("U3"), W("U3", "A1")];
    expect(mustResume(evs)).toEqual({ resumeAt: "A1", dropped: ["U2", "T2", "U3"], resend: [] });
  });
  test("戻り先より前で消えた分は入らない", () => {
    const evs = [...rewritten, U("U3"), A("A3"), E, U("U4"), A("A4"), W("U4", "A3")];
    expect(mustResume(evs).dropped).toEqual(["U4", "A4"]);
  });
});

// claude が応答に付ける「読んだ発言の ID」(replyTo)は、並びだけの判定に足す証拠
describe("TestReadByReply", () => {
  const re = (e: timeline.MessageEvent | timeline.ToolUseEvent, ...replyTo: string[]) => ({ ...e, replyTo });
  // 道具を並列に呼んでいる間に U2 を送り、前からの応答の続き(T2)のあとで止まった
  const parallel = [U("U1"), S("S1"), T("T1", "a"), U("U2"), R("R1"), T("T2", "a")];
  // 応答の ID が無い古い会話で、作業の途中に U2 を送った
  const legacy = [U("U1"), S("S1"), T("T1", ""), U("U2"), R("R1"), A("A1", ""), E];
  const answered = (id: string, first: timeline.MessageEvent | timeline.ToolUseEvent) => [
    U(id),
    S("S1"),
    re(first, id),
    E,
  ];
  const lead = timelinetest.event({ kind: "message", role: "user", from: "lead", text: "L3", messageID: "L3" });
  const tests: { name: string; evs: timeline.Event[]; want: string[] }[] = [
    {
      name: "続きのあとで中断した",
      evs: [...parallel, E, ...answered("U3", A("A3")), U("U4"), W("U4", "A3")],
      want: [],
    },
    { name: "続きのあとで落ちた", evs: [...parallel, ...answered("U3", A("A3")), U("U4"), W("U4", "A3")], want: [] },
    { name: "古い会話", evs: [...legacy, ...answered("U3", A("A3")), U("U4"), W("U4", "A3")], want: [] },
    {
      name: "道具の呼び出しから始まるターン",
      evs: [...parallel, E, ...answered("U3", T("T3")), U("U4"), W("U4", "T3")],
      want: [],
    },
    {
      name: "ターンが続いても、遅れが持ち越されない",
      evs: [...legacy, ...answered("U3", A("A3")), ...answered("U4", A("A4")), U("U5"), W("U5", "A4")],
      want: [],
    },
    {
      name: "ほかの相手の発言",
      evs: [...parallel, E, lead, S("S1"), re(A("A3"), "L3"), E, U("U4"), W("U4", "A3")],
      want: [],
    },
    {
      name: "ID に無い発言は、今までどおり送り直す",
      evs: [...parallel, E, U("U3"), S("S1"), re(A("A3"), "U2"), E, U("U4"), W("U4", "A3")],
      want: ["U3"],
    },
    {
      name: "ID の無い発言は、ID の無い一覧とも合わせない",
      evs: [...parallel, E, old("U3"), S("S1"), re(A("A3"), ""), E, U("U4"), W("U4", "A3")],
      want: ["U3"],
    },
    {
      name: "戻り先より後の応答が読んだ発言は、読まれていないに戻す",
      evs: [...parallel, E, U("U3"), U("U4"), S("S1"), re(A("A3"), "U3", "U4"), E, W("U4", "T2")],
      want: ["U2", "U3"],
    },
    {
      name: "読まれていないに戻したあと、送り直して読まれた",
      evs: [
        ...parallel,
        E,
        U("U3"),
        U("U4"),
        S("S1"),
        re(A("A3"), "U3", "U4"),
        E,
        W("U4", "T2"),
        U("U5"),
        S("S1"),
        re(A("A5"), "U2", "U3", "U5"),
        E,
        U("U6"),
        W("U6", "A5"),
      ],
      want: [],
    },
    {
      name: "サブエージェントの応答は証拠にしない",
      evs: [...parallel, E, U("U3"), S("S1"), re(T(""), "U3"), A("A3"), E, U("U4"), W("U4", "A3")],
      want: ["U3"],
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(mustResume(tt.evs).resend).toEqual(tt.want);
    });
  }
});

describe("TestReceived", () => {
  test("ほかの相手から届いた文と、利用者の発言の写しだけ", () => {
    const evs = [
      U("U1"),
      from("web", "終わりました"),
      copy("web", "急いで"),
      from(timeline.fromApp, "x"),
      restarted,
      A("A1"),
    ];
    expect(timeline.received(evs)).toBe("【web】\n終わりました\n\n【利用者 → web】\n急いで");
    expect(timeline.received([U("U1")])).toBe("");
  });
});

// 書き直しの知らせは画面に出ないので、それだけに答えた文も出さない
describe("TestNoticeReply", () => {
  const N = (id: string) => timelinetest.event({ kind: "notice_sent", messageID: id });
  // replyTo を書かなければ、どれに答えたか分からない文
  const reply = (text: string, ...replyTo: string[]) =>
    timelinetest.event({
      kind: "message",
      role: "assistant",
      text,
      messageID: text,
      replyTo: replyTo.length > 0 ? replyTo : undefined,
    });
  const base = [U("U1"), S("S1"), A("A1"), E, U("U2"), T("T1"), W("U2", "A1"), U("U3"), N("n1")];
  const tests: { name: string; evs: timeline.Event[]; want: string[] }[] = [
    { name: "知らせだけに答えた文", evs: [reply("了解", "n1"), E, S("S1"), reply("答え", "U3"), E], want: ["答え"] },
    { name: "まだターンの途中", evs: [reply("了解", "n1")], want: [] },
    { name: "知らせと発言の両方に答えた文", evs: [reply("答え", "n1", "U3"), E], want: ["答え"] },
    { name: "どれに答えたか分からない文", evs: [reply("答え"), E], want: ["答え"] },
    {
      name: "知らせのターンの道具、許可確認、エラー",
      evs: [
        reply("見ます", "n1"),
        timelinetest.event({ ...T("T2"), replyTo: ["n1"] }),
        timelinetest.event({ kind: "permission_request", requestID: "r1", toolName: "Bash", input: {} }),
        R("T2"),
        reply("見ました"),
        timelinetest.event({ kind: "turn_end", isError: true, text: "失敗" }),
      ],
      want: ["work", "permission", "見ました", "失敗"],
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      for (const build of [timeline.build, timeline.buildLead]) {
        const items = timelinetest.open(build([...base, ...tt.evs], () => false));
        expect(items.slice(3).map((it) => it.text || it.kind)).toEqual(tt.want);
      }
    });
  }
  test("判定と要約は、知らせの記録があっても変わらない", () => {
    const evs = [...base, reply("了解", "n1"), E, S("S1"), reply("答え", "U3"), E, U("U4"), W("U4", "答え")];
    const without = evs.filter((it) => it.kind !== "notice_sent");
    expect(mustResume(evs)).toEqual(mustResume(without));
    expect(pointsOf(evs, "S1")).toEqual(pointsOf(without, "S1"));
    expect(timeline.recap(evs, "web")).toBe(timeline.recap(without, "web"));
    expect(timeline.recap(evs, "web")).toContain("了解");
  });
});

// 圧縮されたことは、作業の途中でも、その場所に 1 行で出す
describe("TestCompactedInViews", () => {
  const kinds = (evs: readonly timeline.Event[]): (string | string[])[][] =>
    [timeline.build, timeline.buildLead].map((build) =>
      build(evs, () => false).map((it) => (it.kind === "work" ? it.tools.map((t) => t.id + t.done) : it.kind)),
    );
  test("作業の途中なら、作業を前後に分ける", () => {
    const want = ["message", ["T1true"], "compacted", ["T2false"]];
    expect(kinds([U("U1"), S("S1"), T("T1"), R("T1"), C, T("T2")])).toEqual([want, want]);
  });
  test("前の作業の結果があとから届いても、前の作業に付く", () => {
    const want = ["message", ["T1true"], "compacted"];
    expect(kinds([U("U1"), S("S1"), T("T1"), C, R("T1")])).toEqual([want, want]);
  });
  test("書き直しで消えた範囲のものは出さない", () => {
    const want = ["message", "message", "message"];
    expect(kinds([U("U1"), S("S1"), A("A1"), E, U("U2"), T("T1"), C, W("U2", "A1"), U("U3")])).toEqual([want, want]);
  });
  test("要約には入れない", () => {
    expect(timeline.recap([U("U1"), C, A("A1")], "a")).toBe(timeline.recap([U("U1"), A("A1")], "a"));
  });
});

// クリアされたことは、その場所に 1 行で出し、前のやり取りも残す
describe("TestClearedInViews", () => {
  test("クリアの前後のやり取りのあいだに出す", () => {
    const cleared = timelinetest.event({ kind: "cleared" });
    const evs = [U("U1"), S("S1"), A("A1"), E, U("/clear"), cleared, S("S2"), E, U("U2"), A("A2"), E];
    for (const build of [timeline.build, timeline.buildLead]) {
      expect(build(evs, () => false).map((it) => it.kind)).toEqual([
        "message",
        "message",
        "message",
        "cleared",
        "message",
        "message",
      ]);
    }
  });
});

describe("TestRewriteInViews", () => {
  const evs = [U("U1"), S("S1"), A("A1"), E, U("U2"), A("A2"), W("U2", "A1"), U("U3")];
  test("画面の項目と要約から、消えた分を除く", () => {
    for (const build of [timeline.build, timeline.buildLead]) {
      const items = timelinetest.open(build(evs, () => false, new Set(["U3"])));
      expect(items.map((i) => [i.text, i.messageID, i.rewritable])).toEqual([
        ["U1", "U1", false],
        ["A1", "A1", false],
        ["U3", "U3", true],
      ]);
    }
    expect(timeline.digest(evs, "a")).toBe("【利用者】\nU1\n\n【a】\nA1\n\n【利用者】\nU3");
    expect(timeline.recap(evs, "a")).toBe("【利用者】\nU1\n\n【a】\nA1\n\n【利用者】\nU3");
  });
});

test("話し手の無い古い発言は、書き直せず、要約では利用者の発言にする", () => {
  const evs = [timelinetest.event({ kind: "message", text: "古い", messageID: "U0" })];
  expect(timeline.rewritable(evs, "").size).toBe(0);
  expect(timeline.recap(evs, "web")).toBe("【利用者】\n古い");
});

// 自動で選んだ AI の知らせは、どこに挟まっても判定を変えない(始め直しの知らせとは違う)
test("自動で選んだ AI の知らせは、書き直しと読まれたかの判定を変えない", () => {
  const auto = timeline.autoNotice(new Date(0), "n1", "自動で Claude を選びました（優先する AI）");
  const base = [U("U1"), S("S1"), A("A1"), E, U("U2"), T("T1"), R("R1"), A("A2"), E, W("U2", "A1"), U("U3")];
  for (let i = 0; i <= base.length; i++) {
    const evs = base.toSpliced(i, 0, auto);
    const at = `${i} 番目に挟む`;
    expect([at, mustResume(evs).resend]).toEqual([at, mustResume(base).resend]);
    expect([at, mustResume(evs).resumeAt]).toEqual([at, mustResume(base).resumeAt]);
    expect([at, pointsOf(evs, "S1")]).toEqual([at, pointsOf(base, "S1")]);
  }
  expect(timeline.isReceived(auto)).toBe(false);
  expect(timeline.isOwn(auto)).toBe(false);
});
