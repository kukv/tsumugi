import { expect, test } from "bun:test";
import { stateOf } from "./checks";
import { declarationRows } from "./declaration";
import type { Facts, Report } from "./judge";
import { headings } from "./sections";

const body = (contents: Readonly<Record<string, string>> = {}): string =>
  Object.keys(headings)
    .map((heading) => `## ${heading}\n\n${contents[heading] ?? "書いた"}\n`)
    .join("\n");
const report = (facts: Partial<Facts> = {}, evidence: readonly string[] = []): Report => ({
  runId: 1,
  attempt: 1,
  head: "aaa",
  facts: { fork: false, files: [], tests: [], areas: [], ...facts },
  proof: { evidence: [...evidence], reason: evidence.length > 0 ? "" : "すべて通った。" },
});
const declare = (labels: readonly string[], made: Report | undefined = report(), text = body(), type = "User") =>
  declarationRows({ number: 7, body: text, user: { type }, labels: labels.map((name) => ({ name })) }, made);
const failed = (rows: ReturnType<typeof declare>): string[] =>
  rows.filter(({ state }) => state === "failure").map(({ name }) => name);

const loosened: Partial<Facts> = { tests: [{ message: "テストが消えた: a", path: "a.test.ts", loosened: true }] };
const renamed: Partial<Facts> = { tests: [{ message: "中身が変わった: a", path: "a.test.ts", loosened: false }] };
const guard: Partial<Facts> = { areas: [{ area: "守り", paths: ["guard.ts"] }] };

test.each([
  ["機能", ["Kind: Feature"], report()],
  ["2 つの種類", ["Kind: Enhancement", "Kind: Documentation"], report()],
  ["証拠のある修正", ["Kind: Bug Fix", "Kind: CI"], report({}, ["a が落ちた"])],
  ["証拠の要らない種類", ["Kind: Refactoring"], report()],
  ["落とせるテストの無い修正", ["Kind: Bug Fix", "Allow: No failing test"], report()],
  ["理由のある、消えたテスト", ["Kind: Feature", "Allow: Test removal"], report(loosened)],
  ["緩んでいない、変わったテスト", ["Kind: Feature"], report(renamed)],
  ["人と決めた変更", ["Kind: Feature", "Decision: Approved"], report(guard)],
  ["人に聞く変更ではない", ["Kind: Feature", "Decision: Not needed"], report(guard)],
  ["決めたものと、当たらないものがある", ["Kind: CI", "Decision: Approved", "Decision: Not needed"], report(guard)],
  ["要らない例外のラベル", ["Kind: Feature", "Allow: No failing test", "Allow: Test removal"], report()],
])("通す: %s", (_, labels, made) => {
  expect(stateOf(declare(labels, made))).toBe("success");
});

test.each([
  ["種類が無い", [], report(), ["種類のラベル"]],
  ["関係の無いラベルだけ", ["Priority: Low"], report(), ["種類のラベル"]],
  ["証拠の無い修正", ["Kind: Bug Fix"], report(), ["修正の証拠"]],
  ["ほかの種類を足して、修正の証拠を逃れる", ["Kind: Bug Fix", "Kind: Refactoring"], report(), ["修正の証拠"]],
  ["消えたテスト", ["Kind: Feature"], report(loosened), ["消えたテスト"]],
  ["別の例外のラベル", ["Kind: Feature", "Decision: Approved"], report(loosened), ["消えたテスト"]],
  ["守りの無断の変更", ["Kind: Feature", "Allow: Test removal"], report(guard), ["人に聞く場所"]],
])("止めて、次にすることを書く: %s", (_, labels, made, names) => {
  const rows = declare(labels, made);
  expect(failed(rows)).toEqual(names);
  expect(rows.every(({ state, next }) => state !== "failure" || next !== undefined)).toBe(true);
});

test.each([
  ["見出しが無い", "背景だけ", [], false],
  ["背景がなし", body({ 背景: "なし" }), [], false],
  ["確認したことが空", body({ 確認したこと: "<!-- 書く -->" }), [], false],
  ["関連が空", body({ 関連: "" }), [], false],
  ["なしでよい見出しがなし", body({ 設計: "なし", 確かめられなかったこと: "なし" }), [], true],
  ["決めたことがあるのに、設計がなし", body({ 設計: "なし" }), ["Decision: Approved"], false],
])("本文: %s", (_, text, labels, ok) => {
  expect(failed(declare(["Kind: Feature", ...labels], report(), text))).toEqual(ok ? [] : ["本文の見出し"]);
});

test("事実がまだ無ければ待つ。ラベルと見出しの不足は、待たずに止める", () => {
  const pull = { number: 7, body: body(), user: { type: "User" }, labels: [{ name: "Kind: Feature" }] };
  expect(stateOf(declarationRows(pull, undefined))).toBe("waiting");
  expect(stateOf(declarationRows({ ...pull, labels: [] }, undefined))).toBe("failure");
  expect(stateOf(declarationRows({ ...pull, body: null }, undefined))).toBe("failure");
});

test("bot の PR は、決まった bot かが分かるまで止めず、決まった bot なら何も求めない", () => {
  const pull = { number: 7, body: "", user: { type: "Bot" }, labels: [] };
  expect(stateOf(declarationRows(pull, undefined))).toBe("waiting");
  expect(stateOf(declarationRows(pull, report({ bot: "Renovate の依存の更新" })))).toBe("success");
  expect(stateOf(declarationRows(pull, report()))).toBe("failure");
});
