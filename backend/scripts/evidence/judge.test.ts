// わざと壊した PR の見本が止まることと、正しい PR を止めすぎないことを確かめる。
import { describe, expect, test } from "bun:test";
import { type Change, judgeResults, makePlan, type Plan, type PullRequest } from "./judge";
import type { Result, Run } from "./results";

type Files = Readonly<Record<string, string>>;

const plan = (body: string, before: Files, after: Files, pr: Partial<PullRequest> = {}): Plan => {
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .map((path): Change => ({ path, status: !(path in before) ? "A" : !(path in after) ? "D" : "M" }));
  return makePlan({ body, author: "kukv", authorType: "User", fromFork: false, ...pr }, changes, {
    base: (path) => before[path],
    head: (path) => after[path],
  });
};

const messages = (made: Pick<Plan, "failures">): string[] => made.failures.map((failure) => failure.message);

const body = (kind: string, ...lines: string[]): string => `## 種類\n\n- ${kind}\n\n## 設計\n\n${lines.join("\n")}\n`;

const code = "backend/src/domain/a.ts";
const spec = "backend/src/domain/a.test.ts";
const before: Files = { [code]: "1", [spec]: `test("a", () => { expect(a()).toBe(1); });` };
const fixed: Files = { [code]: "2", [spec]: `${before[spec]}\ntest("b", () => { expect(a()).toBe(2); });` };
const removed: Files = { [code]: "2", [spec]: "" };

const result = (name: string, status: Result["status"], error = ""): Result => ({ path: spec, name, status, error });
const green = [result("a", "pass"), result("b", "pass")];
const run = (results: readonly Result[], exit = 0): Run => ({ results, exits: { backend: exit } });
const passing = [run(green), run(green), run(green)];
const judge = (made: Plan, old: readonly Result[], windows = old) =>
  judgeResults(made, [
    { os: "macos-latest", after: passing, before: run(old, 1) },
    { os: "windows-latest", after: passing, before: run(windows, 1) },
  ]);

describe("修正の証拠", () => {
  const made = plan(body("修正"), before, fixed);

  test("変わったテストを、修正前のコードでも流す", () => {
    expect(made).toEqual({ failures: [], notes: [], files: [spec], proof: "required" });
  });

  test("修正前で落ちれば通す", () => {
    const judged = judge(made, [result("a", "pass"), result("b", "fail", "AssertionError: 違う")], green);
    expect(judged.failures).toEqual([]);
    expect(judged.notes[0]?.message).toBe(
      "修正の証拠。修正前のコードで落ちた: macos-latest: backend/src/domain/a.test.ts の「b」(AssertionError: 違う)",
    );
  });

  test("片方の OS だけで落ちても通す", () => {
    expect(judge(made, green, [result("b", "fail", "AssertionError: 違う")]).failures).toEqual([]);
  });

  test("効いていないテストの修正を止める", () => {
    expect(messages(judge(made, green))).toEqual([
      "修正の証拠が無い。変わったテストは、修正前のコードでもすべて通った。次のどちらかにする。" +
        "(1) 修正前のコードで、確かめの失敗(expect など)で落ちるテストを足す。" +
        "(2) 落とせるテストを書けないなら、PR の「確認したこと」に「- 落とせるテストが無い理由: …」と「- 代わりの確かめ方: …」の 2 行を書く。",
    ]);
  });

  test("無い API を呼んで落ちるだけの修正を止め、2 行で通せることを伝える", () => {
    const [message] = messages(judge(made, [result("b", "fail", "TypeError: b is not a function")]));
    expect(message).toStartWith(
      "修正の証拠が無い。修正前のコードで落ちたテストはあるが、証拠に数えない(macos-latest: ",
    );
    expect(message).toContain(
      "製品がそれを投げる不具合なら、投げないことや結果を expect で確かめるか、(2) の 2 行を書く。",
    );
  });

  test("テストを変えない修正を止める", () => {
    expect(messages(plan(body("修正"), { [code]: "1" }, { [code]: "2" }))[0]).toStartWith(
      "修正の PR なのに、足したか変えた単体のテストが無い。",
    );
  });

  test("修正前で流れなかったファイルを、通ったと書かずに伝える", () => {
    expect(messages(judge(made, []))[0]).toStartWith(
      "修正の証拠が無い。修正前のコードで 1 件も流れなかったファイルがある(macos-latest: backend/src/domain/a.test.ts、windows-latest: backend/src/domain/a.test.ts)。",
    );
  });

  test("理由と代わりの確かめ方があれば、理由で通し、修正前の結果も記録に残す", () => {
    const text = body("修正", "- 落とせるテストが無い理由: 文言", "- 代わりの確かめ方: 比べた");
    const explained = plan(text, before, fixed);
    expect(explained).toEqual({
      failures: [],
      notes: [{ message: "修正の証拠は理由で通した。落とせるテストが無い理由: 文言 / 代わりの確かめ方: 比べた" }],
      files: [spec],
      proof: "recorded",
    });
    expect(judge(explained, green)).toEqual({
      failures: [],
      notes: [{ message: "修正前のコードでも流した結果: 変わったテストは、修正前のコードでもすべて通った。" }],
    });
    expect(judge(explained, [result("b", "fail", "AssertionError: 違う")], green).notes[0]?.message).toStartWith(
      "修正の証拠。修正前のコードで落ちた: macos-latest: ",
    );
  });

  test("理由だけでは通さない", () => {
    expect(
      plan(body("修正", "- 落とせるテストが無い理由: 文言"), { [code]: "1" }, { [code]: "2" }).failures,
    ).toHaveLength(1);
  });
});

test("修正でなくても、不安定なテストを止める", () => {
  const flaky = [result("a", "pass"), result("b", "fail", "AssertionError: 違う")];
  const judged = judgeResults(plan(body("機能"), before, fixed), [
    { os: "macos-latest", after: [run(green), run(flaky, 1), run(green)], before: undefined },
  ]);
  expect(messages(judged)).toEqual([
    "macos-latest の 2 回目: backend/src/domain/a.test.ts の「b」が落ちた(AssertionError: 違う)。3 回続けて通るように直す。再試行で隠さない。",
  ]);
});

describe("種類", () => {
  test.each([
    ["無い", "", "いまは どれも無い。"],
    ["絞っていない", "## 種類\n- 修正\n- 機能", "いまは 修正、機能。"],
  ])("%sなら止める", (_, text, end) => {
    expect(messages(plan(text, { [code]: "1" }, { [code]: "2" }))).toEqual([
      `「## 種類」に、修正・機能・作り直し・そのほか のうち 1 つだけを書く。${end}`,
    ]);
  });
});

describe("消えたテスト", () => {
  test("テストを消して通す PR を止め、場所を出す", () => {
    const made = plan(body("機能"), before, removed);
    expect(messages(made)).toEqual([
      "消えたか緩んだテストが 1 件ある(下の一覧)。意図したものなら、PR の「確認したこと」に" +
        "「- 消したか緩めたテストの理由: …」を書く。意図しないものなら、テストを戻す。",
    ]);
    expect(made.notes).toEqual([{ path: spec, line: undefined, message: "テストが消えた: a" }]);
  });

  test("理由があれば通し、理由と一覧を残す", () => {
    const made = plan(body("機能", "- 消したか緩めたテストの理由: 機能ごと消した"), before, removed);
    expect(made.failures).toEqual([]);
    expect(made.notes.map((note) => note.message)).toEqual([
      "消したか緩めたテストの理由: 機能ごと消した",
      "テストが消えた: a",
    ]);
  });

  test("E2E のシナリオが消えても止める", () => {
    expect(plan(body("機能"), { "e2e/scenarios/a.spec.ts": `test("a", f)` }, {}).failures).toHaveLength(1);
  });
});

describe("人に聞く場所", () => {
  const store = "backend/src/infra/filestore/schema.ts";
  const guard = "backend/src/domain/guard/guard.ts";
  const ci = ".github/workflows/ci.yml";
  const doc = "docs/superpowers/specs/a.md";
  const touch = (path: string, ...lines: string[]) =>
    plan(body("機能", ...lines), { [path]: "1", [doc]: "## 決めたこと\n" }, { [path]: "2", [doc]: "## 決めたこと\n" });

  test.each([
    [store, "保存データ"],
    ["backend/src/infra/filestore/compat.test.ts", "保存データ"],
    ["backend/src/infra/filestore/testdata/compat/current/tasks.json", "保存データ"],
    [guard, "守り"],
    ["backend/src/infra/agent/codex/profile.ts", "守り"],
    ["backend/src/infra/agent/codex/launch.ts", "守り"],
    ["backend/src/infra/agent/codex/protocol.ts", "守り"],
    ["backend/src/main/spec.ts", "守り"],
    ["backend/src/infra/agent/codex/adapter.ts", "守り"],
    ["backend/src/infra/agent/claude/adapter.ts", "守り"],
    ["backend/src/app/launch/service.ts", "守り"],
    ["backend/src/app/exec/service.ts", "守り"],
    ["backend/src/infra/claudesettings/claudesettings.ts", "守り"],
    ["backend/src/infra/remotelink/link.ts", "守り"],
    ["backend/src/infra/remotelink/certificate.ts", "守り"],
    ["backend/src/infra/config/config.ts", "守り"],
    [ci, "判定の仕組み"],
    ["backend/scripts/evidence/judge.ts", "判定の仕組み"],
    ["backend/scripts/claude-guard-smoke.ts", "判定の仕組み"],
    ["e2e/fakes/claude.ts", "判定の仕組み"],
  ])("%s の無断の変更を止める", (path, area) => {
    expect(messages(touch(path))[0]).toStartWith(`${area}のファイルが変わった(${path})。人と決めた変更なら、`);
  });

  test.each(["backend/src/domain/guard/guard.test.ts", "e2e/scenarios/a.spec.ts", "backend/src/app/a.ts", "docs/a.md"])(
    "%s は人に聞く場所に当たらない",
    (path) => {
      expect(plan(body("機能"), { [path]: "1" }, { [path]: "2" }).failures).toEqual([]);
    },
  );

  test.each([`- 決めたこと: \`${doc}\``, "- 決めたこと: 会話 2027-01-03 守りを外す"])("%s があれば通す", (line) => {
    expect(touch(guard, line).failures).toEqual([]);
    expect(touch(ci, line).failures).toEqual([]);
  });

  test.each([
    ["- 決めたこと: docs/none.md", "「決めたこと」に書いた docs/none.md が無い。正しいパスに直す。"],
    [
      "- 決めたこと: 会話で決めた",
      "「- 決めたこと: …」は、docs/ の設計書のパスか「会話 YYYY-MM-DD <決まった中身>」の形で書く。",
    ],
    [
      "- 決めたこと: 会話 2027-02-30 外す",
      "「- 決めたこと: …」は、docs/ の設計書のパスか「会話 YYYY-MM-DD <決まった中身>」の形で書く。",
    ],
    [
      "- 決めたこと: 会話 2027-01-03",
      "「- 決めたこと: …」は、docs/ の設計書のパスか「会話 YYYY-MM-DD <決まった中身>」の形で書く。",
    ],
  ])("%s では通さない", (line, message) => {
    expect(messages(touch(guard, line))[0]).toBe(message);
    expect(touch(guard, line).failures).toHaveLength(2);
  });

  test("決めたことの記録が無い設計書では通さない", () => {
    const made = plan(body("機能", `- 決めたこと: ${doc}`), { [guard]: "1", [doc]: "" }, { [guard]: "2", [doc]: "" });
    expect(messages(made)[0]).toBe(`${doc} に、人が決めたことの記録が無い。「決めたこと」の節に日付と中身を書く。`);
  });

  test("当たらない理由があれば通し、理由を記録に残す", () => {
    const made = touch(store, "- 人に聞く変更に当たらない理由: 形式は同じ");
    expect(made.failures).toEqual([]);
    expect(made.notes).toEqual([
      { message: `保存データのファイルが変わった(${store})。人に聞く変更に当たらない理由: 形式は同じ` },
    ]);
  });

  test("判定の仕組みには、緩めていない理由を求める", () => {
    expect(touch(ci, "- 人に聞く変更に当たらない理由: 小さい").failures).toHaveLength(1);
    expect(touch(ci, "- 判定を緩めていない理由: 足すだけ").failures).toEqual([]);
    expect(touch(guard, "- 判定を緩めていない理由: 足すだけ").failures).toHaveLength(1);
  });
});

describe("テストを流さなくする設定", () => {
  const vite = (rest: string): string => `export default defineConfig({ base: "./", ${rest} });`;
  const change = (path: string, old: string, now: string) =>
    messages(plan(body("機能"), { [path]: old }, { [path]: now }));

  test.each([
    ["frontend/vite.config.ts", vite(`test: { environment: "jsdom" }`), vite(`test: { exclude: ["**"] }`)],
    ["frontend/vite.config.ts", vite(`test: {}`), vite(`plugins: []`)],
    // 値が別の所にあれば、そこで変えられるので当てる
    ["frontend/vite.config.ts", vite(`test: {}`), `const t = {}; ${vite("test: t")}`],
    ["frontend/vite.config.ts", vite(`test: {}`), vite(`test: {}, ...more`)],
    ["frontend/package.json", `{"scripts":{"test":"vitest run"}}`, `{"scripts":{"test":"true"}}`],
    ["frontend/package.json", `{"scripts":{"build":"tsc && vite build"}}`, `{"scripts":{"build":"vite build"}}`],
    ["package.json", `{"workspaces":["backend","frontend"]}`, `{"workspaces":["backend"]}`],
    ["mise.toml", `[tasks.lint]\nrun = "hutch run lint"`, `[tasks.lint]\nrun = "true"`],
    ["mise.toml", `[tasks.web-test]\nrun = "bun run test"`, ""],
    ["backend/hutch.config.ts", `lint: ["oxlint"]`, `lint: ["true"]`],
    ["backend/tsconfig.json", `{"strict":true}`, `{"strict":false}`],
    ["frontend/.oxlintrc.jsonc", `{"no-var":"error"}`, `{"no-var":"off"}`],
    ["bunfig.toml", "", `[test]\npathIgnorePatterns = ["**"]`],
    ["e2e/playwright.config.ts", "forbidOnly: true", "testIgnore: /./"],
    ["frontend/src/testing/setup.ts", "1", "2"],
    ["frontend/package.json", "{}", "{"],
  ])("%s の変更を止める: %s → %s", (path, old, now) => {
    expect(change(path, old, now)).toHaveLength(1);
    expect(change(path, old, now)[0]).toStartWith(`判定の仕組みのファイルが変わった(${path})。`);
  });

  test("Vitest の設定を別のファイルで足すのを止める", () => {
    expect(plan(body("機能"), {}, { "frontend/vitest.config.ts": "export default {};" }).failures).toHaveLength(1);
  });

  test.each([
    ["frontend/vite.config.ts", vite(`test: {}`), vite(`plugins: [react()], test: {}`)],
    [
      "frontend/package.json",
      `{"devDependencies":{"vitest":"5.1.2"}}`,
      `{"devDependencies":{"vitest":"5.2.0","a":"1.0.0"}}`,
    ],
    ["frontend/package.json", `{"scripts":{"dev":"vite"}}`, `{"scripts":{"dev":"vite --open"}}`],
    [
      "e2e/package.json",
      `{"devDependencies":{"@playwright/test":"1.66.1"}}`,
      `{"devDependencies":{"@playwright/test":"1.67.0"}}`,
    ],
    ["mise.toml", `[tools]\nbun = "1.5.0"`, `[tools]\nbun = "1.6.0"`],
    ["mise.toml", `[tasks.dev]\nrun = "a"`, `[tasks.dev]\nrun = "b"`],
    ["mise.toml", `[tasks.test]\ndescription = "a"\nrun = "t"`, `[tasks.test]\ndescription = "b"\nrun = "t"`],
    ["backend/hutch.config.ts", "// @hutch cli=0.31.0", "// @hutch cli=0.32.0"],
  ])("%s でも、流し方が変わらなければ当てない: %s → %s", (path, old, now) => {
    expect(change(path, old, now)).toEqual([]);
  });
});

describe("テンプレートに沿わない PR", () => {
  const renovate = { author: "renovate[bot]", authorType: "Bot" };
  const manifest = "frontend/package.json";
  const flow = ".github/workflows/ci.yml";

  test.each([
    [
      { [manifest]: `"react": "^18.2.0"`, "bun.lock": "a" },
      { [manifest]: `"react": "^19.0.0"`, "bun.lock": "b" },
    ],
    [
      { [flow]: `uses: a/b@${"a".repeat(40)} # v7\ntimeout-minutes: 30` },
      { [flow]: `uses: a/b@${"b".repeat(40)} # v8.0.1\ntimeout-minutes: 30` },
    ],
  ])("Renovate の版の更新は、本文を見ずに通す", (old, now) => {
    expect(plan("", old, now, renovate)).toEqual({
      failures: [],
      notes: [{ message: "Renovate の依存の更新なので、本文は見ない。" }],
      files: [],
      proof: "none",
    });
  });

  test.each([
    ["コードも変えた", { [code]: "1" }, { [code]: "2" }],
    ["別のパッケージに替えた", { [manifest]: `"react": "18.2.0"` }, { [manifest]: `"raect": "18.2.0"` }],
    ["ワークフローの中身も変えた", { [flow]: "run: bun test" }, { [flow]: "run: true" }],
    ["版でない数を変えた", { [flow]: "timeout-minutes: 30" }, { [flow]: "timeout-minutes: 1" }],
  ])("Renovate でも、%sら、ふつうの PR と同じに扱う", (_, old: Files, now: Files) => {
    expect(messages(plan("", old, now, renovate))[0]).toStartWith("「## 種類」に、");
  });

  test("Scoop の PR は、bucket だけなら通す", () => {
    const scoop = { author: "tsumugi-releaser[bot]", authorType: "Bot" };
    expect(plan("", { "bucket/a.json": "1" }, { "bucket/a.json": "2" }, scoop).failures).toEqual([]);
    expect(plan("", { [code]: "1" }, { [code]: "2" }, scoop).failures).toHaveLength(1);
  });

  test("名前だけが同じ人の PR は、bot とみなさない", () => {
    expect(plan("", { "bun.lock": "a" }, { "bun.lock": "b" }, { author: "renovate[bot]" }).failures).toHaveLength(1);
  });

  test("フォークの PR は、正しくても止め、テストを流さない", () => {
    expect(plan(body("機能"), before, fixed, { fromFork: true })).toEqual({
      failures: [{ message: "フォークからの PR は判定しない。このリポジトリのブランチから PR を作り直す。" }],
      notes: [],
      files: [],
      proof: "none",
    });
  });
});
