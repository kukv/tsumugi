import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  type Checks,
  checksSchema,
  type IssueEvent,
  type Job,
  judge,
  limitMinutes,
  outdated,
  type Pull,
  type Row,
  type Run,
  type Seen,
  type Self,
  stateOf,
  summary,
  waitForChecks,
} from "./checks";

const checks: Checks = { "ci.yml": ["web", "ts (macos-latest)"], "security.yml": ["sca"] };
const pull: Pull = { number: 7, state: "open", body: "本文", head: { sha: "aaa" }, base: { ref: "main" } };
const self: Self = { runId: 100, attempt: 1, pull };

const job = (name: string, conclusion: string | null = "success"): Job => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  html_url: `https://example.com/${name}`,
});

const run = (file: string, id: number, more: Partial<Run> = {}): Run => ({
  id,
  path: `.github/workflows/${file}`,
  event: "pull_request",
  head_sha: "aaa",
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  created_at: "2027-01-03T10:00:10Z",
  html_url: `https://example.com/runs/${id}`,
  pull_requests: [{ number: 7 }],
  ...more,
});

const ciJobs = [job("web"), job("ts (macos-latest)")];
const good: Seen = {
  ownJobs: [job("plan"), job("changed-tests", "skipped"), job("evidence"), job("merge-ready", null)],
  runs: [run("ci.yml", 1), run("security.yml", 2)],
  jobs: new Map([
    [1, ciJobs],
    [2, [job("sca")]],
  ]),
  events: [],
};

const withCi = (ci: Partial<Run>, jobs: readonly Job[] = ciJobs): Seen => ({
  ...good,
  runs: [run("ci.yml", 1, ci), run("security.yml", 2)],
  jobs: new Map([...good.jobs, [1, jobs]]),
});
const event = (name: string, time: string): IssueEvent => ({ event: name, created_at: `2027-01-03T${time}Z` });
const details = (rows: readonly Row[], state: Row["state"]): string[] =>
  rows.filter((row) => row.state === state).map(({ name, detail }) => `${name}: ${detail}`);

test("全部通れば緑にする。単体のテストを変えないときに飛ぶ changed-tests は見ない", () => {
  expect(stateOf(judge(self, checks, good))).toBe("success");
});

const red: readonly (readonly [string, Seen, string])[] = [
  ["evidence が落ちた", { ...good, ownJobs: [job("evidence", "failure")] }, "evidence: failure"],
  ["evidence が取り消された", { ...good, ownJobs: [job("evidence", "cancelled")] }, "evidence: cancelled"],
  ["evidence が飛ばされた", { ...good, ownJobs: [job("evidence", "skipped")] }, "evidence: skipped"],
  [
    "CI の job が落ちた",
    withCi({ conclusion: "failure" }, [job("web", "failure"), job("ts (macos-latest)")]),
    "ci.yml の web: failure",
  ],
  [
    "CI の job が時間切れになった",
    withCi({ conclusion: "failure" }, [job("web"), job("ts (macos-latest)", "timed_out")]),
    "ci.yml の ts (macos-latest): timed_out",
  ],
  [
    "CI が取り消された",
    withCi({ conclusion: "cancelled" }, [job("web"), job("ts (macos-latest)", "cancelled")]),
    "ci.yml の ts (macos-latest): cancelled",
  ],
  [
    "run は成功でも、job が飛ばされた",
    withCi({}, [job("web", "skipped"), job("ts (macos-latest)")]),
    "ci.yml の web: skipped",
  ],
  [
    "job の名前が変わった",
    withCi({}, [job("frontend"), job("ts (macos-latest)")]),
    "ci.yml の web: この名前の job が無い",
  ],
  [
    "一覧に無い job が落ちた",
    withCi({ conclusion: "failure" }, [...ciJobs, job("extra", "failure")]),
    "ci.yml: failure",
  ],
  [
    "同じブランチの別の PR と見分けられない",
    withCi({ pull_requests: [{ number: 7 }, { number: 8 }] }),
    "ci.yml: 同じブランチから開いた PR が 2 つ以上あり、どの PR の結果か見分けられない",
  ],
  [
    "マージ先を変えたあとに CI が流れていない",
    { ...good, events: [event("base_ref_changed", "10:05:00")] },
    "ci.yml: マージ先を変えたあとに流れていない",
  ],
];
for (const [name, seen, detail] of red) {
  test(`${name}なら赤にし、次にすることを書く`, () => {
    const rows = judge(self, checks, seen);
    expect(details(rows, "failure")).toContain(detail);
    expect(rows.every(({ state, next }) => state !== "failure" || next !== undefined)).toBe(true);
  });
}

const waiting: readonly (readonly [string, Seen, string])[] = [
  ["evidence がまだ無い", { ...good, ownJobs: [job("plan", null)] }, "evidence: 終わっていない"],
  ["CI が始まっていない", { ...good, runs: [run("security.yml", 2)] }, "ci.yml: 始まっていない"],
  ["CI が流れている", withCi({ status: "in_progress", conclusion: null }), "ci.yml: 終わっていない"],
  ["別のコミットの CI しか無い", withCi({ head_sha: "bbb" }), "ci.yml: 始まっていない"],
  ["別の PR の CI しか無い", withCi({ pull_requests: [{ number: 8 }] }), "ci.yml: 始まっていない"],
  ["PR の番号の無い CI しか無い", withCi({ pull_requests: [] }), "ci.yml: 始まっていない"],
  ["定期実行の結果しか無い", withCi({ event: "schedule" }), "ci.yml: 始まっていない"],
  ["main の push の結果しか無い", withCi({ event: "push" }), "ci.yml: 始まっていない"],
  ["同じ名前を名乗る別のファイルしか無い", withCi({ path: ".github/workflows/fake.yml" }), "ci.yml: 始まっていない"],
  ["開き直す前の CI しか無い", { ...good, events: [event("reopened", "10:05:00")] }, "ci.yml: 始まっていない"],
  [
    "前のコミットに force push で戻す前の CI しか無い",
    { ...good, events: [event("head_ref_force_pushed", "10:05:00")] },
    "ci.yml: 始まっていない",
  ],
];
for (const [name, seen, detail] of waiting) {
  test(`${name}なら待つ`, () => {
    const rows = judge(self, checks, seen);
    expect(stateOf(rows)).toBe("waiting");
    expect(details(rows, "waiting")).toContain(detail);
  });
}

test("前の run が通っていても、いちばん新しい run を見る", () => {
  const seen: Seen = {
    ...good,
    runs: [run("ci.yml", 1), run("ci.yml", 3, { status: "queued", conclusion: null }), run("security.yml", 2)],
  };
  expect(details(judge(self, checks, seen), "waiting")).toEqual(["ci.yml: 終わっていない"]);
});

test("マージ先を変えたあとに始まった検査なら使う", () => {
  expect(stateOf(judge(self, checks, { ...good, events: [event("base_ref_changed", "10:00:05")] }))).toBe("success");
});

test("マージ先を変えたあとに push したコミットは、CI が始まるのを待つ", () => {
  const seen: Seen = { ...good, runs: [], events: [event("base_ref_changed", "10:05:00")] };
  expect(stateOf(judge(self, checks, seen))).toBe("waiting");
});

test("CI が落ちたら、CI と merge-ready の両方の流し直し方を出す", () => {
  const text = summary(judge(self, checks, withCi({ conclusion: "failure" }, [job("web", "failure")])));
  expect(text).toContain("gh run rerun 1 --failed");
  expect(text).toContain("gh run rerun 100 --failed");
});

test("run が始まったあとの PR の変更を見つける", () => {
  expect(outdated(pull, pull)).toBeUndefined();
  expect(outdated({ ...pull, body: null }, { ...pull, body: "" })).toBeUndefined();
  expect(outdated(pull, { ...pull, state: "closed", body: "別", head: { sha: "bbb" }, base: { ref: "other" } })).toBe(
    "コミット、マージ先、本文、状態(閉じた)",
  );
});

// GitHub の API の偽物。見るたびに seen(何回目か)の状態を返す
function github(seen: (look: number) => Seen, now: Pull = pull) {
  let looks = -1;
  let time = 0;
  return {
    get: async (url: string): Promise<unknown> => {
      if (url.startsWith("/actions/runs?")) {
        looks++;
        return { workflow_runs: seen(looks).runs };
      }
      if (url.startsWith("/pulls/")) {
        return now;
      }
      if (url.startsWith("/issues/")) {
        return seen(Math.max(looks, 0)).events;
      }
      const id = Number(url.split("/")[3]);
      return { jobs: id === self.runId ? seen(looks).ownJobs : seen(looks).jobs.get(id) };
    },
    clock: {
      now: () => time,
      sleep: async (ms: number) => {
        time += ms;
      },
    },
    minutes: () => time / 60_000,
  };
}

test("CI が終わるまで待ってから緑にする", async () => {
  const api = github((look) => (look < 5 ? withCi({ status: "in_progress", conclusion: null }) : good));
  expect(stateOf(await waitForChecks(self, checks, api.get, api.clock))).toBe("success");
  expect(api.minutes()).toBe(2.5);
});

test("緑にする直前に読み直し、CI が流し直されていれば待つ", async () => {
  const api = github((look) => (look === 1 ? withCi({ status: "queued", conclusion: null, run_attempt: 2 }) : good));
  expect(stateOf(await waitForChecks(self, checks, api.get, api.clock))).toBe("success");
  expect(api.minutes()).toBe(0.5);
});

test("古い run を流し直しても、本文が変わっていれば赤にする", async () => {
  const api = github(() => good, { ...pull, body: "直した本文" });
  const rows = await waitForChecks(self, checks, api.get, api.clock);
  expect(details(rows, "failure")).toEqual(["merge-ready: この実行が始まったあとに、PR の本文が変わった"]);
});

test("API を一時的に読めなくても、読めるようになれば緑にする", async () => {
  const api = github(() => good);
  let failures = 3;
  const get = async (url: string): Promise<unknown> => {
    if (failures-- > 0) {
      throw new Error("403 rate limit");
    }
    return api.get(url);
  };
  expect(stateOf(await waitForChecks(self, checks, get, api.clock))).toBe("success");
});

test("API を読めないまま上限に達したら赤にし、読めなかったことを書く", async () => {
  const api = github(() => good);
  const rows = await waitForChecks(self, checks, () => Promise.reject(new Error("502 /x")), api.clock);
  expect(details(rows, "failure")).toEqual([
    "merge-ready: 45 分待っても合否が決まらなかった(最後は GitHub の API を読めなかった: 502 /x)",
  ]);
});

test("CI が始まらないまま上限に達したら赤にし、どれが始まらないかを残す", async () => {
  const api = github(() => ({ ...good, runs: [run("security.yml", 2)] }));
  const rows = await waitForChecks(self, checks, api.get, api.clock);
  expect(stateOf(rows)).toBe("failure");
  expect(details(rows, "waiting")).toEqual(["ci.yml: 始まっていない"]);
  expect(api.minutes()).toBe(limitMinutes);
});

test("待っているあいだに PR が閉じたら、上限まで待たずに終える", async () => {
  const api = github(() => withCi({ pull_requests: [] }), { ...pull, state: "closed" });
  expect(stateOf(await waitForChecks(self, checks, api.get, api.clock))).toBe("failure");
  expect(api.minutes()).toBe(0);
});

const workflowSchema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      name: z.string().optional(),
      "timeout-minutes": z.number(),
      strategy: z.object({ matrix: z.object({ os: z.array(z.string()) }) }).optional(),
      steps: z.array(z.object({ env: z.record(z.string(), z.string()).optional() })),
    }),
  ),
});

function workflow(file: string) {
  const text = readFileSync(path.join(import.meta.dir, "../../../.github/workflows", file), "utf8");
  return workflowSchema.parse(Bun.YAML.parse(text)).jobs;
}

test("evidence.yml の一覧が、ci.yml と security.yml の job と合う", () => {
  const listed = (workflow("evidence.yml")["merge-ready"]?.steps ?? []).flatMap(({ env }) => env?.["CHECKS"] ?? []);
  const names = (file: string): string[] =>
    Object.entries(workflow(file)).flatMap(([id, { name, strategy }]) =>
      strategy === undefined
        ? [name ?? id]
        : strategy.matrix.os.map((os) => name?.replace("${{ matrix.os }}", os) ?? `${id} (${os})`),
    );
  expect(listed.map((text) => checksSchema.parse(JSON.parse(text)))).toEqual([
    { "ci.yml": names("ci.yml"), "security.yml": names("security.yml") },
  ]);
});

test("job の時間切れより先に、理由を出して終わる", () => {
  expect(workflow("evidence.yml")["merge-ready"]?.["timeout-minutes"]).toBeGreaterThan(limitMinutes + 1);
});
