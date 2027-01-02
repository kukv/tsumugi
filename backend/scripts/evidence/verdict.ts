// evidence の job の入口。plan と 2 つの OS の結果を合わせて、合否を 1 つにする。
// 使い方: PLAN_RESULT=… TESTS_RESULT=… bun verdict.ts <plan.json> <成果物を展開したディレクトリ>
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { type Finding, judgeResults, planSchema } from "./judge";
import { type OsResults, readJunit, readVitest, type Run } from "./results";

const [planPath = "", resultsDir = ""] = process.argv.slice(2);

const failures: Finding[] = [];
const notes: Finding[] = [];
if (process.env["PLAN_RESULT"] !== "success") {
  failures.push({ message: "plan の job が終わらなかった。その job のログを見て直す。" });
} else {
  const plan = planSchema.parse(JSON.parse(readFileSync(planPath, "utf8")));
  failures.push(...plan.failures);
  notes.push(...plan.notes);
  if (plan.files.length > 0) {
    if (process.env["TESTS_RESULT"] !== "success") {
      failures.push({ message: "changed-tests の job が終わらなかった。その job のログを見て直す。" });
    }
    const judged = judgeResults(
      plan,
      ["macos-latest", "windows-latest"].map((os) => readOs(os)),
    );
    failures.push(...judged.failures);
    notes.push(...judged.notes);
  }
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
    ...(notes.length === 0 ? [] : ["### 記録", ...notes.map(item)]),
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
  return { os, after: [1, 2, 3].map((i) => read(`after-${i}`)), before: read("before") };
}

// 中身は PR から来るので、ワークフローのコマンドや Markdown として読まれないよう逃がす
function annotation(level: "error" | "notice", { message, path: file, line }: Finding): string {
  const data = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const property = (text: string): string => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
  const at = file === undefined ? "" : ` file=${property(file)}${line === undefined ? "" : `,line=${line}`}`;
  return `::${level}${at}::${data(message)}`;
}

function item({ message, path: file, line }: Finding): string {
  const text = file === undefined ? message : `${file}${line === undefined ? "" : `:${line}`} ${message}`;
  return `- ${text.replace(/\s+/g, " ").replace(/[\\`*_[\]<>&|@#~]/g, (c) => `&#${c.codePointAt(0)};`)}`;
}
