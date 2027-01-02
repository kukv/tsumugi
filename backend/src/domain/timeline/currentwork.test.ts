import { expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import * as timeline from "./timeline";

const use = (toolUseID: string, toolName: string, input: unknown) =>
  timelinetest.event({ kind: "tool_use", toolUseID, toolName, input });
const result = (toolUseID: string) => timelinetest.event({ kind: "tool_result", toolUseID });
const ask = (requestID: string, toolName: string, input: unknown) =>
  timelinetest.event({ kind: "permission_request", requestID, toolName, input });
const resolve = (requestID: string) => timelinetest.event({ kind: "permission_resolved", requestID, outcome: "allow" });
const summary = (...events: timeline.Event[]) =>
  timeline.describe(events.reduce(timeline.advance, timeline.noProgress));

const bash = use("b", "Bash", { command: "bun test auth" });
const edit = use("e", "Edit", { file_path: "/w/src/callback.ts" });
const permission = ask("p", "Bash", { command: "terraform plan" });
const question = ask("q", "AskUserQuestion", {});
const turnEnd = timelinetest.event({ kind: "turn_end" });
const composing = { text: "応答を作成中", detail: "" };

test("まだ記録が無ければ応答を作成中", () => {
  expect(summary()).toEqual(composing);
});

test("Bash のコマンドを出す", () => {
  expect(summary(bash)).toEqual({ text: "Bash: bun test auth", detail: "bun test auth" });
});

test("最後に始めた道具を表示し、結果が届いたら前の実行中の道具に戻す", () => {
  expect(summary(bash, edit)).toEqual({ text: "Edit: callback.ts", detail: "/w/src/callback.ts" });
  expect(summary(bash, edit, result("e"))).toEqual(summary(bash));
  expect(summary(bash, edit, result("b"), result("e"))).toEqual(composing);
});

const pathInputs: { input: Record<string, string>; detail: string }[] = [
  { input: { path: "C:\\work\\src\\callback.ts" }, detail: "C:\\work\\src\\callback.ts" },
  { input: { notebook_path: "notes/callback.ts", text: "表示しない" }, detail: "notes/callback.ts" },
];
test.each(pathInputs)("パスの入力ではファイル名を出す %j", ({ input, detail }) => {
  expect(summary(use("read", "Read", input))).toEqual({ text: "Read: callback.ts", detail });
});

test("1 行目の 80 文字までを表示し、コマンド全文を詳細に残す", () => {
  const first = "あ".repeat(80);
  const command = `${first}い\r\n2 行目`;
  expect(summary(use("b", "Bash", { background: false, command }))).toEqual({
    text: `Bash: ${first}…`,
    detail: command,
  });
  expect(summary(use("b", "Bash", { command: "bun test\n bun run lint" }))).toEqual({
    text: "Bash: bun test",
    detail: "bun test\n bun run lint",
  });
});

test("確認を道具より優先し、複数の確認があれば最後に届いた確認を出す", () => {
  const waiting = { text: "許可待ち: Bash terraform plan", detail: "terraform plan" };
  expect(summary(permission, edit)).toEqual(waiting);
  expect(summary(permission, edit, question)).toEqual({ text: "回答待ち", detail: "" });
  expect(summary(permission, edit, question, resolve("q"))).toEqual(waiting);
  expect(summary(permission, edit, resolve("p"))).toEqual(summary(edit));
  expect(summary(question, resolve("q"))).toEqual(composing);
});

test("ターンが終わると道具を片づけ、返事を待っている確認を残す", () => {
  expect(summary(edit, turnEnd)).toEqual(composing);
  expect(summary(edit, question, turnEnd)).toEqual({ text: "回答待ち", detail: "" });
  expect(summary(edit, question, turnEnd, resolve("q"))).toEqual(composing);
});

test("tsumugi の道具は表示名だけを出す", () => {
  const input = { instruction: "作業の指示", repo: "taiga" };
  expect(summary(use("spawn", timeline.toolWsSpawn, input))).toEqual({ text: "エージェントを作成", detail: "" });
  expect(summary(ask("spawn", timeline.toolWsSpawn, input))).toEqual({
    text: "許可待ち: エージェントを作成",
    detail: "",
  });
});
