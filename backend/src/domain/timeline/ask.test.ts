import { describe, expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import * as timeline from "./timeline";

const twoQuestions = `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[{"label":"りんご","description":""}],"extra":1}],"metadata":{"source":"x"}}`;

describe("TestAskText", () => {
  const tests: { name: string; tool: string; input: string; want: string }[] = [
    { name: "許可確認", tool: "Bash", input: `{"command":"git push"}`, want: "Bash の実行の許可を求めています" },
    {
      name: "ネットワークの許可確認は、ネットワーク接続の許可の文にする",
      tool: "SandboxNetworkAccess",
      input: `{"host":"example.com"}`,
      want: "ネットワーク接続の許可を求めています",
    },
    {
      name: "起動の許可確認は、アプリの起動の許可の文にする",
      tool: "mcp__tsumugi__ws_launch",
      input: `{"command":"mise run dev"}`,
      want: "アプリの起動の許可を求めています",
    },
    {
      name: "エージェントを作る許可確認は、使用率を載せない",
      tool: "mcp__tsumugi__ws_spawn",
      input: `{"title":"修正","reason":"Claude の週の使用率が 92% です"}`,
      want: "エージェントを作る許可を求めています",
    },
    { name: "質問は 1 つ目の文を出す", tool: "AskUserQuestion", input: twoQuestions, want: "質問があります: 色は？" },
    {
      name: "読めない質問",
      tool: "AskUserQuestion",
      input: `{"questions":[]}`,
      want: "AskUserQuestion の実行の許可を求めています",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const ev = timelinetest.event({
        kind: "permission_request",
        requestID: "r1",
        toolName: tt.tool,
        input: JSON.parse(tt.input),
      });
      expect(timeline.askText(ev.toolName, ev.input)).toBe(tt.want);
    });
  }
});
