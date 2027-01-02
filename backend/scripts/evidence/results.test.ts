import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type OsResults, proofOf, readJunit, readVitest, type Result, type Run, unstable } from "./results";

const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-evidence-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("readJunit", () => {
  // bun の版を上げて書き方が変わったら、ここで気づく
  test("本物の bun test の結果から、種類ごとの失敗を見分ける", () => {
    writeFileSync(
      path.join(dir, "a.test.ts"),
      `import { describe, expect, test } from "bun:test";
       describe("外 <&>", () => {
         test('確かめ "x"', () => { expect(["<a>"]).toEqual([]); });
         test("無い関数", () => { ({}).foo(); });
         test("投げた", () => { throw new Error("だめ"); });
         test("時間切れ", () => new Promise(() => {}), 20);
         test.skip("飛ばす", () => {});
         test("通る", () => {});
       });`,
    );
    writeFileSync(
      path.join(dir, "b.test.ts"),
      `import "./none"; import { test } from "bun:test"; test("x", () => {});`,
    );
    const report = path.join(dir, "report.xml");
    spawnSync(
      process.execPath,
      ["test", "--reporter=junit", `--reporter-outfile=${report}`, "./a.test.ts", "./b.test.ts"],
      {
        cwd: dir,
      },
    );
    const results = readJunit(readFileSync(report, "utf8"));
    const of = (name: string): string[] =>
      results.filter((r) => r.name === `外 <&> > ${name}`).map((r) => `${r.path} ${r.status} ${r.error.split(":")[0]}`);
    expect(of('確かめ "x"')).toEqual(["backend/a.test.ts fail AssertionError"]);
    expect(of("無い関数")).toEqual(["backend/a.test.ts fail TypeError"]);
    expect(of("投げた")).toEqual(["backend/a.test.ts fail Error"]);
    expect(of("時間切れ")).toEqual(["backend/a.test.ts fail TimeoutError"]);
    expect(of("飛ばす")).toEqual(["backend/a.test.ts skip "]);
    expect(of("通る")).toEqual(["backend/a.test.ts pass "]);
    expect(results.filter((r) => r.path === "backend/b.test.ts" && r.status === "pass")).toEqual([]);
  });
});

test("readVitest は、Windows のパスと読み込みの失敗も読む", () => {
  const json = JSON.stringify({
    testResults: [
      {
        name: "D:\\a\\tsumugi\\frontend\\src\\a.test.tsx",
        status: "failed",
        assertionResults: [
          { fullName: "外 中", status: "failed", failureMessages: ["AssertionError: 違う\n  at x"] },
          { fullName: "通る", status: "passed", failureMessages: [] },
        ],
      },
      { name: "/w/frontend/src/b.test.ts", status: "failed", message: "Failed to resolve", assertionResults: [] },
    ],
  });
  expect(readVitest(json)).toEqual([
    { path: "frontend/src/a.test.tsx", name: "外 中", status: "fail", error: "AssertionError: 違う\n  at x" },
    { path: "frontend/src/a.test.tsx", name: "通る", status: "pass", error: "" },
    { path: "frontend/src/b.test.ts", name: "(読み込み)", status: "fail", error: "SyntaxError: Failed to resolve" },
  ]);
});

const file = "backend/src/a.test.ts";
const pass: Result = { path: file, name: "足す", status: "pass", error: "" };
const fail = (error: string): Result => ({ ...pass, status: "fail", error });
const run = (results: readonly Result[], exit = 0): Run => ({ results, exits: { backend: exit } });
const os = (after: readonly (readonly Result[] | undefined)[], before?: readonly Result[]): OsResults => ({
  os: "macos-latest",
  after: after.map((results) => (results === undefined ? undefined : run(results))),
  before: before === undefined ? undefined : run(before, 1),
});

describe("unstable", () => {
  test("3 回とも通れば何も返さない", () => {
    expect(unstable(os([[pass], [pass], [pass]]), [file])).toEqual([]);
  });

  test("1 回でも落ちれば返す", () => {
    expect(unstable(os([[pass], [fail("AssertionError: 違う")], [pass]]), [file])).toEqual([
      "macos-latest の 2 回目: backend/src/a.test.ts の「足す」が落ちた(AssertionError: 違う)",
    ]);
  });

  test("1 件ずつは通っていても、終了コードが 0 でなければ返す", () => {
    const results: OsResults = { os: "macos-latest", after: [run([pass]), run([pass], 1)], before: undefined };
    expect(unstable(results, [file])).toEqual([
      "macos-latest の 2 回目: backend のテストは通ったのに、終了コードが 1 だった(afterAll の失敗や、テストの外で投げたエラー)",
    ]);
  });

  test("結果が残らない回と、テストが流れないファイルも落とす", () => {
    expect(unstable(os([undefined, []]), [file])).toEqual([
      "macos-latest の 1 回目: テストの結果が残らなかった(途中で止まったか、時間切れ)",
      "macos-latest の 2 回目: backend/src/a.test.ts のテストが 1 件も流れなかった",
    ]);
  });
});

describe("proofOf", () => {
  test.each([
    "AssertionError: 違う",
    "TimeoutError: test timed out",
    "Error: だめ",
    "TestingLibraryElementError: 無い",
  ])("修正前で %s なら証拠にする", (error) => {
    expect(proofOf(os([[pass]], [fail(error)]), [file]).evidence).toHaveLength(1);
  });

  test.each([
    "TypeError: foo is not a function",
    "ReferenceError: foo is not defined",
    "SyntaxError: Export named 'foo' not found",
    "Error: Cannot find module './foo'",
    "Error: Element type is invalid: expected a string",
    "Error: ENOENT: no such file or directory, open '/w/docs/fixtures/a.json'",
  ])("修正前で %s なら証拠にしない", (error) => {
    const proof = proofOf(os([[pass]], [fail(error)]), [file]);
    expect(proof.evidence).toEqual([]);
    expect(proof.rejected).toHaveLength(1);
  });

  test("PR のコードでも落ちるか、流れていないテストは証拠にしない", () => {
    expect(proofOf(os([[pass], [fail("x")]], [fail("AssertionError: 違う")]), [file]).evidence).toEqual([]);
    expect(proofOf(os([[]], [fail("AssertionError: 違う")]), [file]).evidence).toEqual([]);
  });

  test("変えていないファイルの失敗は証拠にしない", () => {
    expect(proofOf(os([[pass]], [fail("AssertionError: 違う")]), ["backend/src/b.test.ts"]).evidence).toEqual([]);
  });

  test("修正前で 1 件も流れなかったファイルを返す", () => {
    expect(proofOf(os([[pass]], []), [file]).absent).toEqual(["macos-latest: backend/src/a.test.ts"]);
    expect(proofOf(os([[pass]]), [file]).absent).toEqual(["macos-latest: backend/src/a.test.ts"]);
    expect(proofOf(os([[pass]], [pass]), [file]).absent).toEqual([]);
  });
});
