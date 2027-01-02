// merge-ready の job の入口。CI、security、evidence が全部通り、申告が事実と合うときだけ、成功で終わる。
// 使い方: CHECKS=… GH_TOKEN=… bun gate.ts
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checksSchema, eventSchema, stateOf, summary, waitForChecks } from "./checks";
import { annotation } from "./format";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`環境変数 ${name} が無い`);
  }
  return value;
};

const api = `${env("GITHUB_API_URL")}/repos/${env("GITHUB_REPOSITORY")}`;
const token = env("GH_TOKEN");

const read = async (url: string): Promise<Response> => {
  const response = await fetch(`${api}${url}`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    console.log(`GitHub の API を読めなかった。待って読み直す: ${response.status} ${url}`);
    throw new Error(`${response.status} ${url}`);
  }
  return response;
};

const report = async (artifactId: number): Promise<string> => {
  const bytes = await (await read(`/actions/artifacts/${artifactId}/zip`)).bytes();
  const zip = path.join(mkdtempSync(path.join(env("RUNNER_TEMP"), "report-")), "report.zip");
  writeFileSync(zip, bytes);
  try {
    return execFileSync("unzip", ["-p", zip, "report.json"], { encoding: "utf8", maxBuffer: 1 << 26 });
  } catch {
    return "";
  }
};

const rows = await waitForChecks(
  {
    runId: Number(env("GITHUB_RUN_ID")),
    pull: eventSchema.parse(JSON.parse(readFileSync(env("GITHUB_EVENT_PATH"), "utf8"))).pull_request,
  },
  checksSchema.parse(JSON.parse(env("CHECKS"))),
  { get: async (url): Promise<unknown> => (await read(url)).json(), report },
  { now: Date.now, sleep: Bun.sleep },
);

for (const { name, state, detail, next, findings = [] } of rows) {
  console.log(`${state}: ${name}: ${detail}`);
  if (state === "failure") {
    console.log(annotation("error", { message: `${name}: ${detail}。${next ?? ""}` }));
  }
  for (const finding of findings) {
    console.log(annotation(state === "failure" ? "error" : "notice", finding));
  }
}
appendFileSync(process.env["GITHUB_STEP_SUMMARY"] ?? "/dev/null", summary(rows));
process.exitCode = stateOf(rows) === "success" ? 0 : 1;
