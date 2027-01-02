import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reportSchema } from "./judge";

const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-evidence-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const junit = (inner: string): string => `<testcase name="a" classname="" file="src/a.test.ts">${inner}</testcase>`;
const vitest = JSON.stringify({
  testResults: [
    { name: "/w/frontend/src/b.test.ts", status: "passed", assertionResults: [{ fullName: "b", status: "passed" }] },
  ],
});

// 結果を置いて evidence.ts を流す。before は、修正前の回のファイルの名前と中身
function verdict(name: string, before: Readonly<Record<string, string>>) {
  const root = path.join(dir, name);
  mkdirSync(root);
  const facts = { fork: false, files: ["backend/src/a.test.ts", "frontend/src/b.test.ts"], tests: [], areas: [] };
  writeFileSync(path.join(root, "facts.json"), JSON.stringify(facts));
  writeFileSync(path.join(root, "event.json"), JSON.stringify({ pull_request: { head: { sha: "aaa" } } }));
  for (const os of ["macos-latest", "windows-latest"]) {
    const results = path.join(root, `evidence-results-${os}`);
    mkdirSync(results);
    for (const i of [1, 2, 3]) {
      writeFileSync(path.join(results, `after-${i}.xml`), junit(""));
      writeFileSync(path.join(results, `after-${i}.json`), vitest);
      writeFileSync(path.join(results, `after-${i}-exits.json`), `{"backend":0,"frontend":0}`);
    }
    for (const [file, text] of Object.entries(before)) {
      writeFileSync(path.join(results, file), text);
    }
  }
  const { status } = spawnSync(
    process.execPath,
    [path.join(import.meta.dir, "evidence.ts"), path.join(root, "facts.json"), root, path.join(root, "report.json")],
    {
      env: {
        ...process.env,
        PLAN_RESULT: "success",
        TESTS_RESULT: "success",
        GITHUB_RUN_ID: "5",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_EVENT_PATH: path.join(root, "event.json"),
        GITHUB_STEP_SUMMARY: path.join(root, "summary.md"),
      },
    },
  );
  return { status, report: reportSchema.parse(JSON.parse(readFileSync(path.join(root, "report.json"), "utf8"))) };
}

test("修正前の回で画面の結果だけが残らなくても、バックエンドの結果を証拠にし、どの回の事実かを残す", () => {
  const { status, report } = verdict("half", {
    "before.xml": junit(`<failure type="AssertionError" message="違う" />`),
    "before-exits.json": `{"backend":1,"frontend":1}`,
  });
  expect(status).toBe(0);
  expect(report).toMatchObject({ runId: 5, attempt: 2, head: "aaa" });
  expect(report.proof.evidence).toEqual([
    "macos-latest: backend/src/a.test.ts の「a」(AssertionError: 違う)",
    "windows-latest: backend/src/a.test.ts の「a」(AssertionError: 違う)",
  ]);
});

test("修正前の回が途中で止まり、結果が書きかけでも、不合格にしない", () => {
  const { status, report } = verdict("broken", { "before.json": `{"testResults":[`, "before-exits.json": "{}" });
  expect(status).toBe(0);
  expect(report.proof.evidence).toEqual([]);
});
