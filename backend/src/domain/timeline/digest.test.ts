import { describe, expect, test } from "bun:test";
import * as digest from "./digest";
import * as event from "./event";
import * as item from "./item";

const userMsg = (text: string) => new event.Event({ kind: event.kindMessage, role: event.roleUser, text });
const agentMsg = (text: string) => new event.Event({ kind: event.kindMessage, role: event.roleAssistant, text });

describe("TestDigest", () => {
  test("Digest", () => {
    const events = [
      userMsg("直して"),
      new event.Event({ kind: event.kindToolUse, toolName: "Bash" }),
      agentMsg("直しました"),
      new event.Event({ kind: event.kindMessage, role: event.roleUser, to: "x", text: "写し" }),
      new event.Event({ kind: event.kindMessage, role: event.roleUser, from: event.fromApp, text: "知らせ" }),
      new event.Event({ kind: event.kindError, text: "失敗" }),
    ];
    expect(digest.digest(events, "structure")).toBe("【利用者】\n直して\n\n【structure】\n直しました");
    expect(digest.digest([], "structure")).toBe("（まだ会話はありません）");
  });
});

describe("TestDigestCapsLength", () => {
  test("1 件は 2,000 文字まで", () => {
    const got = digest.digest([userMsg("あ".repeat(3000))], "a");
    expect(got).toBe("【利用者】\n" + "あ".repeat(2000) + "…（以下略）");
  });
  test("全体は 16,000 文字まで、新しい発言を残す", () => {
    const events: event.Event[] = [];
    for (let i = 0; i < 20; i++) {
      events.push(userMsg("あ".repeat(1500)));
    }
    events.push(agentMsg("最後の発言"));
    const got = digest.digest(events, "a");
    expect([...got].length).toBeLessThanOrEqual(16000);
    expect(got.startsWith("（これより前の ")).toBe(true);
    expect(got).toContain(" 件は省きました）\n\n【利用者】");
    expect(got.endsWith("【a】\n最後の発言")).toBe(true);
  });
});

// 要約には、利用者のほかに、届いた文と、ws_* で送った文も入る。利用者に向けた知らせは入れない。
describe("TestRecap", () => {
  test("Recap", () => {
    const msg = { kind: event.kindMessage, role: event.roleUser } as const;
    const use = (toolName: string, input: string) =>
      new event.Event({ kind: event.kindToolUse, toolName, input: JSON.parse(input) });
    const events = [
      new event.Event({ ...msg, from: event.fromApp, text: "引き継ぎ" }),
      userMsg("そろえて"),
      use(item.toolWsSpawn, `{"repo":"api","instruction":"直して"}`),
      use("Bash", `{"command":"ls"}`),
      new event.Event({ ...msg, to: "api", text: "写し" }),
      new event.Event({ ...msg, from: "api", text: "報告" }),
      use(item.toolWsMsg, `{"to":"api","text":"続けて"}`),
      new event.Event({ ...msg, from: event.fromAppToUser, text: event.sessionRestarted }),
      agentMsg("終わりました"),
    ];
    const want =
      "【tsumugi アプリ】\n引き継ぎ\n\n【利用者】\nそろえて\n\n【orchestrator → api】\n直して\n\n【利用者 → api】\n写し\n\n" +
      "【api】\n報告\n\n【orchestrator → api】\n続けて\n\n【orchestrator】\n終わりました";
    expect(digest.recap(events, "orchestrator")).toBe(want);
  });
});

describe("Review Focus", () => {
  test("絵文字はコードポイントで数えて切る", () => {
    const got = digest.digest([userMsg("🧵".repeat(2001))], "a");
    expect(got).toBe("【利用者】\n" + "🧵".repeat(2000) + "…（以下略）");
    expect(digest.digest([userMsg("🧵".repeat(2000))], "a")).toBe("【利用者】\n" + "🧵".repeat(2000));
  });
});
