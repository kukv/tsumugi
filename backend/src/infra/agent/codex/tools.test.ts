import { describe, expect, test } from "bun:test";
import type { ToolSpec } from "../../../app/session/cli";
import { callTool, dynamicTools, toolResponse } from "./tools";

const spec: ToolSpec = {
  name: "ws_msg",
  description: "送る",
  input: { to: { description: "宛先", optional: false }, note: { description: "補足", optional: true } },
  handle: (args) => Promise.resolve({ text: JSON.stringify(args), isError: false }),
};
const signal = new AbortController().signal;
const call = (name: string, input: unknown, tools = [spec]) =>
  callTool(tools, name, input, signal, () => Promise.resolve(false));

describe("dynamicTools", () => {
  test("省けない入力だけを required にする", () => {
    expect(dynamicTools([spec])).toEqual([
      {
        type: "function",
        name: "ws_msg",
        description: "送る",
        inputSchema: {
          type: "object",
          properties: { to: { type: "string", description: "宛先" }, note: { type: "string", description: "補足" } },
          required: ["to"],
          additionalProperties: false,
        },
      },
    ]);
  });
});

describe("callTool", () => {
  test("知っている入力だけを渡す。省いたものと null は渡さない", async () => {
    expect(await call("ws_msg", { to: "lead", note: null, extra: "x" })).toEqual({
      text: '{"to":"lead"}',
      isError: false,
    });
  });

  test("今は渡されていない道具は断る", async () => {
    expect(await call("ws_spec", {})).toEqual({ text: "ws_spec は今は使えません", isError: true });
  });

  test("足りない入力と文字列でない入力は断る", async () => {
    expect(await call("ws_msg", {})).toEqual({ text: "to を文字列で渡してください", isError: true });
    expect(await call("ws_msg", { to: "a", note: 1 })).toEqual({
      text: "note を文字列で渡してください",
      isError: true,
    });
  });

  test("投げたものは、道具のエラーにする", async () => {
    const broken = { ...spec, handle: () => Promise.reject(new Error("だめ")) };
    const got = await call("ws_msg", { to: "a" }, [broken]);
    expect(toolResponse(got)).toEqual({ contentItems: [{ type: "inputText", text: "だめ" }], success: false });
  });
});
