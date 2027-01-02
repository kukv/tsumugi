import { describe, expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import * as timeline from "./timeline";

const userMsg = (text: string) => timelinetest.event({ kind: "message", role: "user", text });
const agentMsg = (text: string) => timelinetest.event({ kind: "message", role: "assistant", text });

describe("TestDigest", () => {
  test("Digest", () => {
    const events = [
      userMsg("直して"),
      timelinetest.event({ kind: "tool_use", toolName: "Bash" }),
      agentMsg("直しました"),
      timelinetest.event({ kind: "message", role: "user", to: "x", text: "写し" }),
      timelinetest.event({
        kind: "message",
        role: "user",
        from: timeline.fromApp,
        text: "知らせ",
      }),
      timelinetest.event({ kind: "error", text: "失敗" }),
    ];
    expect(timeline.digest(events, "stratus")).toBe("【利用者】\n直して\n\n【stratus】\n直しました");
    expect(timeline.digest([], "stratus")).toBe("（まだ会話はありません）");
  });
});

describe("TestDigestCapsLength", () => {
  test("1 件は 2,000 文字まで", () => {
    const got = timeline.digest([userMsg("あ".repeat(3000))], "a");
    expect(got).toBe("【利用者】\n" + "あ".repeat(2000) + "…（以下略）");
  });
  test("全体は 16,000 文字まで、新しい発言を残す", () => {
    const events: timeline.Event[] = [];
    for (let i = 0; i < 20; i++) {
      events.push(userMsg("あ".repeat(1500)));
    }
    events.push(agentMsg("最後の発言"));
    const got = timeline.digest(events, "a");
    expect([...got].length).toBeLessThanOrEqual(16000);
    expect(got.startsWith("（これより前の ")).toBe(true);
    expect(got).toContain(" 件は省きました）\n\n【利用者】");
    expect(got.endsWith("【a】\n最後の発言")).toBe(true);
  });
});

// 要約には、利用者のほかに、届いた文と、ws_* で送った文も入る。利用者に向けた知らせは入れない。
describe("TestRecap", () => {
  test("Recap", () => {
    const msg = { kind: "message", role: "user" } as const;
    const use = (toolName: string, input: string) =>
      timelinetest.event({ kind: "tool_use", toolName, input: JSON.parse(input) });
    const events = [
      timelinetest.event({ ...msg, from: timeline.fromApp, text: "引き継ぎ" }),
      userMsg("そろえて"),
      use(timeline.toolWsSpawn, `{"repo":"api","instruction":"直して"}`),
      use("Bash", `{"command":"ls"}`),
      timelinetest.event({ ...msg, to: "api", text: "写し" }),
      timelinetest.event({ ...msg, from: "api", text: "報告" }),
      use(timeline.toolWsMsg, `{"to":"api","text":"続けて"}`),
      timelinetest.event({ ...msg, from: timeline.fromAppToUser, text: timeline.sessionRestarted("claude") }),
      agentMsg("終わりました"),
    ];
    const want =
      "【tsumugi アプリ】\n引き継ぎ\n\n【利用者】\nそろえて\n\n【orchestrator → api】\n直して\n\n【利用者 → api】\n写し\n\n" +
      "【api】\n報告\n\n【orchestrator → api】\n続けて\n\n【orchestrator】\n終わりました";
    expect(timeline.recap(events, "orchestrator")).toBe(want);
  });
});

test("別の PC から届いた文の写しは、始め直しの要約でも、渡し直すまとめでも見分ける", () => {
  const msg = { kind: "message", role: "user", to: "api" } as const;
  const events = [
    timelinetest.event({ ...msg, text: "手元の写し" }),
    timelinetest.event({ ...msg, text: "届いた写し", via: "居間の PC" }),
  ];
  const want = "【利用者 → api】\n手元の写し\n\n【別の PC の利用者 → api】\n届いた写し";
  expect(timeline.recap(events, "lead")).toBe(want);
  expect(timeline.received(events)).toBe(want);
});

describe("Review Focus", () => {
  test("絵文字はコードポイントで数えて切る", () => {
    const got = timeline.digest([userMsg("🧵".repeat(2001))], "a");
    expect(got).toBe("【利用者】\n" + "🧵".repeat(2000) + "…（以下略）");
    expect(timeline.digest([userMsg("🧵".repeat(2000))], "a")).toBe("【利用者】\n" + "🧵".repeat(2000));
  });
});
