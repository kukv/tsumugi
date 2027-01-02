// merge-ready の job の入口。CI、security、evidence が全部通ったときだけ、成功で終わる。
// 使い方: CHECKS=… GH_TOKEN=… bun merge-ready.ts
import { appendFileSync, readFileSync } from "node:fs";
import { checksSchema, eventSchema, stateOf, summary, waitForChecks } from "./checks";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`環境変数 ${name} が無い`);
  }
  return value;
};

const api = `${env("GITHUB_API_URL")}/repos/${env("GITHUB_REPOSITORY")}`;
const token = env("GH_TOKEN");

const rows = await waitForChecks(
  {
    runId: Number(env("GITHUB_RUN_ID")),
    attempt: Number(env("GITHUB_RUN_ATTEMPT")),
    pull: eventSchema.parse(JSON.parse(readFileSync(env("GITHUB_EVENT_PATH"), "utf8"))).pull_request,
  },
  checksSchema.parse(JSON.parse(env("CHECKS"))),
  async (path) => {
    const response = await fetch(`${api}${path}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.log(`GitHub の API を読めなかった。待って読み直す: ${response.status} ${path}`);
      throw new Error(`${response.status} ${path}`);
    }
    return response.json();
  },
  { now: Date.now, sleep: Bun.sleep },
);

for (const { name, state, detail, next } of rows) {
  console.log(`${state}: ${name}: ${detail}`);
  if (state === "failure") {
    console.log(`::error::${`${name}: ${detail}。${next ?? ""}`.replaceAll("%", "%25").replace(/[\r\n]+/g, " ")}`);
  }
}
appendFileSync(process.env["GITHUB_STEP_SUMMARY"] ?? "/dev/null", summary(rows));
process.exitCode = stateOf(rows) === "success" ? 0 : 1;
