// わざと壊した PR の見本から、事実が漏れなく出ることと、当たらないものを拾いすぎないことを確かめる。
import { describe, expect, test } from "bun:test";
import { type Change, type Facts, judgeResults, makeFacts, type PullRequest } from "./judge";
import type { Result, Run } from "./results";

type Files = Readonly<Record<string, string>>;

const facts = (before: Files, after: Files, pr: Partial<PullRequest> = {}): Facts => {
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .map((path): Change => ({ path, status: !(path in before) ? "A" : !(path in after) ? "D" : "M" }));
  return makeFacts({ author: "kukv", authorType: "User", fromFork: false, ...pr }, changes, {
    base: (path) => before[path],
    head: (path) => after[path],
  });
};

const nothing: Facts = { fork: false, files: [], tests: [], areas: [] };

const code = "backend/src/domain/a.ts";
const spec = "backend/src/domain/a.test.ts";
const before: Files = { [code]: "1", [spec]: `test("a", () => { expect(a()).toBe(1); });` };
const fixed: Files = { [code]: "2", [spec]: `${before[spec]}\ntest("b", () => { expect(a()).toBe(2); });` };
const removed: Files = { [code]: "2", [spec]: "" };

const result = (name: string, status: Result["status"], error = ""): Result => ({ path: spec, name, status, error });
const green = [result("a", "pass"), result("b", "pass")];
const run = (results: readonly Result[], exit = 0): Run => ({ results, exits: { backend: exit } });
const passing = [run(green), run(green), run(green)];
const judge = (old: readonly Result[] | undefined, windows = old) =>
  judgeResults(
    [spec],
    [
      { os: "macos-latest", after: passing, before: old && run(old, 1) },
      { os: "windows-latest", after: passing, before: windows && run(windows, 1) },
    ],
  );

describe("修正の証拠", () => {
  test("足したか変えたテストを流す", () => {
    expect(facts(before, fixed)).toEqual({ ...nothing, files: [spec] });
  });

  test("修正前で落ちたテストを、証拠にする", () => {
    expect(judge([result("a", "pass"), result("b", "fail", "AssertionError: 違う")], green)).toEqual({
      failures: [],
      proof: { evidence: ["macos-latest: backend/src/domain/a.test.ts の「b」(AssertionError: 違う)"], reason: "" },
    });
  });

  test.each([
    ["どれも通った", green, "変わったテストは、修正前のコードでもすべて通った。"],
    [
      "無い API を呼んで落ちた",
      [result("b", "fail", "TypeError: b is not a function")],
      "修正前のコードで落ちたテストはあるが、証拠に数えない(macos-latest: ",
    ],
    ["1 件も流れなかった", [], "修正前のコードで 1 件も流れなかったファイルがある(macos-latest: "],
    ["結果が残らなかった", undefined, "修正前のコードで 1 件も流れなかったファイルがある(macos-latest: "],
  ])("修正前の回で%sとき、証拠にせず理由を残すが、不合格にはしない", (_, old, reason) => {
    const judged = judge(old);
    expect(judged.failures).toEqual([]);
    expect(judged.proof.evidence).toEqual([]);
    expect(judged.proof.reason).toStartWith(reason);
  });
});

test("不安定なテストを止める", () => {
  const flaky = [result("a", "pass"), result("b", "fail", "AssertionError: 違う")];
  const judged = judgeResults(
    [spec],
    [{ os: "macos-latest", after: [run(green), run(flaky, 1), run(green)], before: undefined }],
  );
  expect(judged.failures).toEqual([
    "macos-latest の 2 回目: backend/src/domain/a.test.ts の「b」が落ちた(AssertionError: 違う)。3 回続けて通るように直す。再試行で隠さない。",
  ]);
});

describe("消えたテスト", () => {
  test("消したテストと場所を出す", () => {
    expect(facts(before, removed).tests).toEqual([
      { path: spec, line: undefined, message: "テストが消えた: a", loosened: true },
    ]);
  });

  test("E2E のシナリオが消えても出す", () => {
    expect(facts({ "e2e/scenarios/a.spec.ts": `test("a", f)` }, {}).tests).toHaveLength(1);
  });
});

describe("人に聞く場所", () => {
  const store = "backend/src/infra/filestore/schema.ts";
  const guard = "backend/src/domain/guard/guard.ts";
  const ci = ".github/workflows/ci.yml";
  const areas = (path: string) => facts({ [path]: "1" }, { [path]: "2" }).areas;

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
  ] as const)("%s の変更は %s に当たる", (path, area) => {
    expect(areas(path)).toEqual([{ area, paths: [path] }]);
  });

  test.each(["backend/src/domain/guard/guard.test.ts", "e2e/scenarios/a.spec.ts", "backend/src/app/a.ts", "docs/a.md"])(
    "%s は人に聞く場所に当たらない",
    (path) => {
      expect(areas(path)).toEqual([]);
    },
  );
});

describe("テストを流さなくする設定", () => {
  const vite = (rest: string): string => `export default defineConfig({ base: "./", ${rest} });`;
  const change = (path: string, old: string, now: string) => facts({ [path]: old }, { [path]: now }).areas;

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
  ])("%s の変更は判定の仕組みに当たる: %s → %s", (path, old, now) => {
    expect(change(path, old, now)).toEqual([{ area: "判定の仕組み", paths: [path] }]);
  });

  test("Vitest の設定を別のファイルで足すのも当たる", () => {
    expect(facts({}, { "frontend/vitest.config.ts": "export default {};" }).areas).toHaveLength(1);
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

describe("申告を求めない PR", () => {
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
  ])("Renovate の版の更新を見分け、ほかの事実は出さない", (old, now) => {
    expect(facts(old, now, renovate)).toEqual({ ...nothing, bot: "Renovate の依存の更新" });
  });

  test.each([
    ["コードも変えた", { [code]: "1" }, { [code]: "2" }],
    ["別のパッケージに替えた", { [manifest]: `"react": "18.2.0"` }, { [manifest]: `"raect": "18.2.0"` }],
    ["ワークフローの中身も変えた", { [flow]: "run: bun test" }, { [flow]: "run: true" }],
    ["版でない数を変えた", { [flow]: "timeout-minutes: 30" }, { [flow]: "timeout-minutes: 1" }],
  ])("Renovate でも、%sら、ふつうの PR と同じに扱う", (_, old: Files, now: Files) => {
    expect(facts(old, now, renovate).bot).toBeUndefined();
  });

  test("Scoop の PR は、bucket だけなら見分ける", () => {
    const scoop = { author: "tsumugi-releaser[bot]", authorType: "Bot" };
    expect(facts({ "bucket/a.json": "1" }, { "bucket/a.json": "2" }, scoop).bot).toBe("Scoop の定義の更新");
    expect(facts({ [code]: "1" }, { [code]: "2" }, scoop).bot).toBeUndefined();
  });

  test("名前だけが同じ人の PR は、bot とみなさない", () => {
    expect(facts({ "bun.lock": "a" }, { "bun.lock": "b" }, { author: "renovate[bot]" }).bot).toBeUndefined();
  });

  test("フォークの PR は、テストを流さない", () => {
    expect(facts(before, fixed, { fromFork: true })).toEqual({ ...nothing, fork: true });
  });
});
