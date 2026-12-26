import { describe, expect, it } from "vitest";
import { inputHead, inputPretty, toolHead, workSummary } from "./summary";

describe("inputHead", () => {
  it("JSON の最初の文字列の値を頭にする", () => {
    expect(inputHead('{"command":"rg redirect_uris -n","description":"探す"}')).toBe("rg redirect_uris -n");
    expect(inputHead('{"limit":3,"file_path":"main.tf"}')).toBe("main.tf");
  });

  it("読めないか形が違えば元の文字列のまま", () => {
    expect(inputHead("")).toBe("");
    expect(inputHead("not json")).toBe("not json");
    expect(inputHead("null")).toBe("null");
    expect(inputHead('"just a string"')).toBe('"just a string"');
    expect(inputHead('{"n":1}')).toBe('{"n":1}');
  });

  it("空のオブジェクトは何も出さない(ws_ls など入力の無い道具)", () => {
    expect(inputHead("{}")).toBe("");
  });

  it("改行は空白にし、長いものは切る", () => {
    expect(inputHead('{"command":"a\\nb"}')).toBe("a b");
    expect(inputHead(JSON.stringify({ command: "x".repeat(100) }))).toBe(`${"x".repeat(60)}…`);
  });
});

describe("workSummary", () => {
  it("道具の名前と入力の頭を ・ でつなぐ", () => {
    expect(
      workSummary([
        {
          id: "1",
          name: "Bash",
          label: "Bash",
          input: '{"command":"rg redirect_uris"}',
          output: "",
          isError: false,
          done: true,
          peer: "",
          text: "",
        },
        {
          id: "2",
          name: "Edit",
          label: "Edit",
          input: '{"file_path":"main.tf"}',
          output: "",
          isError: false,
          done: true,
          peer: "",
          text: "",
        },
        {
          id: "3",
          name: "TodoWrite",
          label: "TodoWrite",
          input: "{}",
          output: "",
          isError: false,
          done: false,
          peer: "",
          text: "",
        },
      ]),
    ).toBe("Bash rg redirect_uris ・ Edit main.tf ・ TodoWrite");
  });

  it("道具の名前はバックエンドが決めた表示の名前(label)を使う", () => {
    expect(
      workSummary([
        {
          id: "1",
          name: "mcp__plugin_tsumugi_ws__ws_spawn",
          label: "エージェントを作る",
          input: '{"repo":"aurora"}',
          output: "",
          isError: false,
          done: true,
          peer: "",
          text: "",
        },
      ]),
    ).toBe("エージェントを作る aurora");
  });
});

describe("inputPretty", () => {
  it("JSON は字下げし、読めなければそのまま", () => {
    expect(inputPretty('{"command":"git push","timeout":5}')).toBe('{\n  "command": "git push",\n  "timeout": 5\n}');
    expect(inputPretty("not json")).toBe("not json");
  });
});

describe("toolHead", () => {
  const base = { id: "1", name: "x", label: "x", input: '{"to":"aurora"}', output: "", isError: false, done: true };
  it("やり取りの行は、相手と本文の頭(1 行にして切る)", () => {
    expect(toolHead({ ...base, peer: "aurora", text: "【報告】\n直しました" })).toBe("aurora 【報告】 直しました");
    expect(toolHead({ ...base, peer: "a", text: "x".repeat(100) })).toBe(`a ${"x".repeat(60)}…`);
  });
  it("相手の無いやり取り(引き継ぎ)は、前に空白を付けず本文の頭から始まる", () => {
    expect(toolHead({ ...base, peer: "", text: "このタスクは…\n続き" })).toBe("このタスクは… 続き");
  });
  it("やり取りでなければ入力の頭", () => {
    expect(toolHead({ ...base, peer: "", text: "" })).toBe("aurora");
  });
});
