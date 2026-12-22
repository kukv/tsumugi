import { expect, test } from "vitest";
import type { ItemView } from "../../api/client";
import { sampleQuestion, sampleTimeline } from "../../testing/samples";
import { agentNow } from "./agentNow";

const empty = { running: null, permission: null, question: null };

test("待っている許可は requestId と toolName と入力を返す", () => {
  expect(agentNow(sampleTimeline).permission).toEqual({
    requestId: "req_01",
    toolName: "Bash",
    input: '{"command":"git push origin fix-zitadel-login"}',
  });
});

test("答え済みの許可だけなら permission は null", () => {
  const answered = sampleTimeline.map((i): ItemView => (i.kind === "permission" ? { ...i, permission: "allow" } : i));
  expect(agentNow(answered).permission).toBeNull();
});

test("最後が終わっていない作業なら、最後の未完了の行の label を running に返す", () => {
  const work: ItemView = {
    ...sampleTimeline[3],
    tools: [
      { ...sampleTimeline[3].tools[0], label: "Edit", done: false },
      { ...sampleTimeline[3].tools[0], label: "helm template", done: false },
      { ...sampleTimeline[3].tools[0], label: "Bash", done: true },
    ],
  };
  expect(agentNow([work]).running).toBe("helm template");
});

test("最後がメッセージなら running は null", () => {
  const work: ItemView = {
    ...sampleTimeline[3],
    tools: [{ ...sampleTimeline[3].tools[0], done: false }],
  };
  expect(agentNow([work, sampleTimeline[4]]).running).toBeNull();
});

test("待っている質問は最初の質問の文を返す", () => {
  expect(agentNow([sampleQuestion]).question).toBe("push したあと PR を作りますか？");
});

test("何も無ければすべて null", () => {
  expect(agentNow([])).toEqual(empty);
});
