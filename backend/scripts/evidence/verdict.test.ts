import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-evidence-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const junit = (inner: string): string => `<testcase name="a" classname="" file="src/a.test.ts">${inner}</testcase>`;
const vitest = JSON.stringify({
  testResults: [
    { name: "/w/frontend/src/b.test.ts", status: "passed", assertionResults: [{ fullName: "b", status: "passed" }] },
  ],
});

test("修正前の回で画面の結果だけが残らなくても、バックエンドの結果を証拠にする", () => {
  const plan = {
    failures: [],
    notes: [],
    files: ["backend/src/a.test.ts", "frontend/src/b.test.ts"],
    proof: "required",
  };
  writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  for (const os of ["macos-latest", "windows-latest"]) {
    const results = path.join(dir, `evidence-results-${os}`);
    mkdirSync(results);
    for (const i of [1, 2, 3]) {
      writeFileSync(path.join(results, `after-${i}.xml`), junit(""));
      writeFileSync(path.join(results, `after-${i}.json`), vitest);
      writeFileSync(path.join(results, `after-${i}-exits.json`), `{"backend":0,"frontend":0}`);
    }
    writeFileSync(path.join(results, "before.xml"), junit(`<failure type="AssertionError" message="違う" />`));
    writeFileSync(path.join(results, "before-exits.json"), `{"backend":1,"frontend":1}`);
  }

  const { status, stdout } = spawnSync(
    process.execPath,
    [path.join(import.meta.dir, "verdict.ts"), path.join(dir, "plan.json"), dir],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PLAN_RESULT: "success",
        TESTS_RESULT: "success",
        GITHUB_STEP_SUMMARY: path.join(dir, "summary.md"),
      },
    },
  );

  expect(stdout).toBe(
    "::notice::修正の証拠。修正前のコードで落ちた: macos-latest: backend/src/a.test.ts の「a」(AssertionError: 違う) / " +
      "windows-latest: backend/src/a.test.ts の「a」(AssertionError: 違う)\n",
  );
  expect(status).toBe(0);
});
