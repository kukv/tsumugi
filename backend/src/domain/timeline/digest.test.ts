import { describe, expect, test } from "bun:test";
import * as timeline from "./timeline";

const userMsg = (text: string) => new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleUser, text });
const agentMsg = (text: string) =>
  new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleAssistant, text });

describe("TestDigest", () => {
  test("Digest", () => {
    const events = [
      userMsg("直して"),
      new timeline.Event({ kind: timeline.kindToolUse, toolName: "Bash" }),
      agentMsg("直しました"),
      new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleUser, to: "x", text: "写し" }),
      new timeline.Event({
        kind: timeline.kindMessage,
        role: timeline.roleUser,
        from: timeline.fromApp,
        text: "知らせ",
      }),
      new timeline.Event({ kind: timeline.kindError, text: "失敗" }),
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
    const msg = { kind: timeline.kindMessage, role: timeline.roleUser } as const;
    const use = (toolName: string, input: string) =>
      new timeline.Event({ kind: timeline.kindToolUse, toolName, input: JSON.parse(input) });
    const events = [
      new timeline.Event({ ...msg, from: timeline.fromApp, text: "引き継ぎ" }),
      userMsg("そろえて"),
      use(timeline.toolWsSpawn, `{"repo":"api","instruction":"直して"}`),
      use("Bash", `{"command":"ls"}`),
      new timeline.Event({ ...msg, to: "api", text: "写し" }),
      new timeline.Event({ ...msg, from: "api", text: "報告" }),
      use(timeline.toolWsMsg, `{"to":"api","text":"続けて"}`),
      new timeline.Event({ ...msg, from: timeline.fromAppToUser, text: timeline.sessionRestarted }),
      agentMsg("終わりました"),
    ];
    const want =
      "【tsumugi アプリ】\n引き継ぎ\n\n【利用者】\nそろえて\n\n【orchestrator → api】\n直して\n\n【利用者 → api】\n写し\n\n" +
      "【api】\n報告\n\n【orchestrator → api】\n続けて\n\n【orchestrator】\n終わりました";
    expect(timeline.recap(events, "orchestrator")).toBe(want);
  });
});

describe("Review Focus", () => {
  test("絵文字はコードポイントで数えて切る", () => {
    const got = timeline.digest([userMsg("🧵".repeat(2001))], "a");
    expect(got).toBe("【利用者】\n" + "🧵".repeat(2000) + "…（以下略）");
    expect(timeline.digest([userMsg("🧵".repeat(2000))], "a")).toBe("【利用者】\n" + "🧵".repeat(2000));
  });
});
