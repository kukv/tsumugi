import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as timeline from "./timeline";

const twoQuestions = `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[{"label":"りんご","description":""}],"extra":1}],"metadata":{"source":"x"}}`;

const answersOf = (o: Record<string, string>): ReadonlyMap<string, string> => new Map(Object.entries(o));

describe("TestAnsweredInput", () => {
  test("AnsweredInput", () => {
    const got = timeline.answeredInput(
      "AskUserQuestion",
      JSON.parse(twoQuestions),
      answersOf({ "色は？": "赤", "果物は？": "りんご, みかん" }),
    );
    // 元の入力(知らない項目も含む)をそのまま残し、answers を足す
    const want = `{"answers":{"果物は？":"りんご, みかん","色は？":"赤"},"metadata":{"source":"x"},"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[{"label":"りんご","description":""}],"extra":1}]}`;
    expect(got).toEqual(JSON.parse(want));
  });
});

describe("TestAnsweredInputRejects", () => {
  const tests: { name: string; tool: string; input: string; answers: Record<string, string>; message: string }[] = [
    {
      name: "答えの無い質問がある",
      tool: "AskUserQuestion",
      input: twoQuestions,
      answers: { "色は？": "赤" },
      message: "入力が正しくありません: 「果物は？」に回答してください",
    },
    {
      name: "答えが空白だけ",
      tool: "AskUserQuestion",
      input: twoQuestions,
      answers: { "色は？": "赤", "果物は？": "  " },
      message: "入力が正しくありません: 「果物は？」に回答してください",
    },
    {
      name: "知らない質問への答え",
      tool: "AskUserQuestion",
      input: twoQuestions,
      answers: { "色は？": "赤", "果物は？": "りんご", "犬は？": "柴" },
      message: "入力が正しくありません: 「犬は？」という質問はありません",
    },
    {
      name: "質問ではない道具",
      tool: "Bash",
      input: twoQuestions,
      answers: { "色は？": "赤", "果物は？": "りんご" },
      message: "入力が正しくありません: 質問ではない確認には回答できません",
    },
    {
      name: "質問として読めない入力",
      tool: "AskUserQuestion",
      input: `{"questions":[]}`,
      answers: {},
      message: "入力が正しくありません: 質問ではない確認には回答できません",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const run = () => timeline.answeredInput(tt.tool, JSON.parse(tt.input), answersOf(tt.answers));
      expect(run).toThrow(ValidationError);
      expect(run).toThrow(tt.message);
    });
  }
});

describe("TestDenyMessage", () => {
  test("DenyMessage", () => {
    expect(timeline.denyMessage("AskUserQuestion")).toBe("User declined");
    expect(timeline.denyMessage("Bash")).toBe("利用者が拒否しました");
  });
});
