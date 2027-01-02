// evidence の job の入口。plan の事実と 2 つの OS の結果を合わせて、合否と、merge-ready が読む事実を出す。
// 使い方: PLAN_RESULT=… TESTS_RESULT=… bun evidence.ts <facts.json> <結果を展開したディレクトリ> <書き出す report.json>
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { annotation, type Finding, item } from "./format";
import { factsSchema, judgeResults, type Report } from "./judge";
import { type OsResults, readJunit, readVitest, type Run } from "./results";

const [factsPath = "", resultsDir = "", out = ""] = process.argv.slice(2);

const failures: Finding[] = [];
const notes: Finding[] = [];
if (process.env["PLAN_RESULT"] !== "success") {
  failures.push({ message: "plan の job が終わらなかった。その job のログを見て直す。" });
} else {
  const facts = factsSchema.parse(JSON.parse(readFileSync(factsPath, "utf8")));
  let proof: Report["proof"] = { evidence: [], reason: "足したか変えた単体のテストが無い。" };
  if (facts.fork) {
    failures.push({ message: "フォークからの PR は判定しない。このリポジトリのブランチから PR を作り直す。" });
  }
  if (facts.files.length > 0) {
    if (process.env["TESTS_RESULT"] !== "success") {
      failures.push({ message: "changed-tests の job が終わらなかった。その job のログを見て直す。" });
    }
    const judged = judgeResults(
      facts.files,
      ["macos-latest", "windows-latest"].map((os) => readOs(os)),
    );
    failures.push(...judged.failures.map((message) => ({ message })));
    proof = judged.proof;
  }
  // GitHub が差分に出す注記は 1 手順に 10 件までなので、緩んだものを先にする
  notes.push(...facts.tests.toSorted((a, b) => Number(b.loosened) - Number(a.loosened)));
  const report: Report = {
    runId: Number(process.env["GITHUB_RUN_ID"]),
    attempt: Number(process.env["GITHUB_RUN_ATTEMPT"]),
    head: z
      .object({ pull_request: z.object({ head: z.object({ sha: z.string() }) }) })
      .parse(JSON.parse(readFileSync(process.env["GITHUB_EVENT_PATH"] ?? "", "utf8"))).pull_request.head.sha,
    facts,
    proof,
  };
  writeFileSync(out, JSON.stringify(report, null, 2));
}

for (const failure of failures) {
  console.log(annotation("error", failure));
}
for (const note of notes) {
  console.log(annotation("notice", note));
}
appendFileSync(
  process.env["GITHUB_STEP_SUMMARY"] ?? "/dev/null",
  [
    `## 証拠の検査: ${failures.length === 0 ? "合格" : "不合格"}`,
    ...(failures.length === 0 ? [] : ["### 直すこと", ...failures.map(item)]),
    ...(notes.length === 0 ? [] : ["### 変わったテスト", ...notes.map(item)]),
    "",
  ].join("\n\n"),
);
process.exitCode = failures.length === 0 ? 0 : 1;

function readOs(os: string): OsResults {
  const text = (name: string): string | undefined => {
    const file = path.join(resultsDir, `evidence-results-${os}`, name);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };
  // 片方のパッケージの結果だけが無ければ、読めた分を使う。無いほうは、流れなかったファイルとして出る
  const read = (name: string): Run | undefined => {
    const exits = text(`${name}-exits.json`);
    const junit = text(`${name}.xml`);
    const vitest = text(`${name}.json`);
    return exits === undefined
      ? undefined
      : {
          exits: z.record(z.string(), z.number()).parse(JSON.parse(exits)),
          results: [
            ...(junit === undefined ? [] : readJunit(junit)),
            ...(vitest === undefined ? [] : readVitest(vitest)),
          ],
        };
  };
  // 修正前の回は時間で止めるので、書きかけの結果が残ることがある。読めなければ、結果が無いのと同じにする
  const readBefore = (): Run | undefined => {
    try {
      return read("before");
    } catch {
      return undefined;
    }
  };
  return { os, after: [1, 2, 3].map((i) => read(`after-${i}`)), before: readBefore() };
}
