// evidence の job の入口。plan と 2 つの OS の結果を合わせて、合否を 1 つにする。
// 使い方: PLAN_RESULT=… TESTS_RESULT=… bun verdict.ts <plan.json> <成果物を展開したディレクトリ>
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Finding, judgeResults, type Plan, planSchema } from "./judge";
import { type OsResults, readJunit, readVitest, type Result } from "./results";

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
      ["macos-latest", "windows-latest"].map((os) => readOs(plan, os)),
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

function readOs(plan: Plan, os: string): OsResults {
  const read = (name: string): Result[] | undefined => {
    const reports = [
      { dir: "backend/", file: `${name}.xml`, parse: readJunit },
      { dir: "frontend/", file: `${name}.json`, parse: readVitest },
    ].filter(({ dir }) => plan.files.some((file) => file.startsWith(dir)));
    const parsed = reports.map(({ file, parse }) => {
      const report = path.join(resultsDir, `evidence-results-${os}`, file);
      return existsSync(report) ? parse(readFileSync(report, "utf8")) : undefined;
    });
    return parsed.includes(undefined) ? undefined : parsed.flatMap((results) => results ?? []);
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
