import { describe, expect, test } from "bun:test";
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
  readReport,
  type Self,
  stateOf,
  summary,
  waitForChecks,
} from "./checks";
import type { Report } from "./judge";
import { headings } from "./sections";

const checks: Checks = {
  "ci.yml": ["web", "ts (macos-latest)"],
  "evidence.yml": ["evidence"],
  "security.yml": ["sca"],
};
const body = Object.keys(headings)
  .map((heading) => `## ${heading}\n\n書いた\n`)
  .join("\n");
const pull: Pull = {
  number: 7,
  state: "open",
  body,
  user: { type: "User" },
  labels: [{ name: "Kind: Feature" }],
  head: { sha: "aaa" },
  base: { ref: "main" },
};
const self: Self = { runId: 100, pull };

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
const evidenceJobs = [job("plan"), job("changed-tests", "skipped"), job("evidence")];
const good: Seen = {
  runs: [run("ci.yml", 1), run("security.yml", 2), run("evidence.yml", 3)],
  jobs: new Map([
    [1, ciJobs],
    [2, [job("sca")]],
    [3, evidenceJobs],
  ]),
  events: [],
};
const report: Report = {
  runId: 3,
  attempt: 1,
  head: "aaa",
  facts: { fork: false, files: [], tests: [], areas: [] },
  proof: { evidence: [], reason: "" },
};

const withCi = (ci: Partial<Run>, jobs: readonly Job[] = ciJobs): Seen => ({
  ...good,
  runs: [run("ci.yml", 1, ci), run("security.yml", 2), run("evidence.yml", 3)],
  jobs: new Map([...good.jobs, [1, jobs]]),
});
const withEvidence = (conclusion: string): Seen => ({
  ...good,
  jobs: new Map([...good.jobs, [3, [job("evidence", conclusion)]]]),
});
const event = (name: string, time: string): IssueEvent => ({ event: name, created_at: `2027-01-03T${time}Z` });
const details = (rows: readonly Row[], state: Row["state"]): string[] =>
  rows.filter((row) => row.state === state).map(({ name, detail }) => `${name}: ${detail}`);

test("全部通れば緑にする。単体のテストを変えないときに飛ぶ changed-tests は見ない", () => {
  expect(stateOf(judge(self, checks, good))).toBe("success");
});

const red: readonly (readonly [string, Seen, string])[] = [
  ["evidence が落ちた", withEvidence("failure"), "evidence.yml の evidence: failure"],
  ["evidence が取り消された", withEvidence("cancelled"), "evidence.yml の evidence: cancelled"],
  ["evidence が飛ばされた", withEvidence("skipped"), "evidence.yml の evidence: skipped"],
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
  ["CI が始まっていない", { ...good, runs: good.runs.slice(1) }, "ci.yml: 始まっていない"],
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
    runs: [...good.runs, run("ci.yml", 4, { status: "queued", conclusion: null })],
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

test("run が始まったあとの PR の変更を見つける。ラベルと本文は今のものを読むので比べない", () => {
  expect(outdated(pull, { ...pull, body: "別", labels: [] })).toBeUndefined();
  expect(outdated(pull, { ...pull, state: "closed", head: { sha: "bbb" }, base: { ref: "other" } })).toBe(
    "コミット、マージ先、状態(閉じた)",
  );
});

describe("evidence の事実", () => {
  const evidence = run("evidence.yml", 3);

  test("同じ回の、同じコミットのものだけを読む", () => {
    expect(readReport(JSON.stringify(report), evidence)).toEqual(report);
  });

  test.each([
    ["別の run", { ...report, runId: 4 }],
    ["別の回", { ...report, attempt: 2 }],
    ["別のコミット", { ...report, head: "bbb" }],
    ["足りない項目", { ...report, proof: undefined }],
    ["知らない項目", { ...report, facts: { ...report.facts, ok: true } }],
    ["知らない場所", { ...report, facts: { ...report.facts, areas: [{ area: "別", paths: ["a"] }] } }],
  ])("%sなら読まない", (_, other) => {
    expect(readReport(JSON.stringify(other), evidence)).toBeUndefined();
  });

  test.each(["", "{", "null"])("壊れた中身(%p)なら読まない", (text) => {
    expect(readReport(text, evidence)).toBeUndefined();
  });
});

test("PR から来た文字を、Markdown として読まれないように要約に出す", () => {
  const text = summary([
    { name: "a", state: "failure", detail: "b", findings: [{ message: "<img src=x>\n| [x](http://y) `z`" }] },
  ]);
  expect(text).toContain("- &#60;img src=x&#62; &#124; &#91;x&#93;(http://y) &#96;z&#96;");
});

interface Fake {
  // 見るたびに、何回目かを受けて PR の状態を返す
  readonly seen?: (look: number) => Seen;
  readonly pull?: (look: number) => Pull;
  readonly artifacts?: readonly { name: string; expired: boolean }[];
  readonly report?: unknown;
}

// GitHub の API の偽物
function github({
  seen = () => good,
  pull: now = () => pull,
  artifacts = [{ name: "evidence-report-1", expired: false }],
  report: text = report,
}: Fake = {}) {
  let looks = 0;
  let time = 0;
  const get = async (url: string): Promise<unknown> => {
    if (url.startsWith("/actions/runs?")) {
      looks++;
      return { workflow_runs: seen(looks - 1).runs };
    }
    if (url.startsWith("/pulls/")) {
      return now(looks);
    }
    if (url.startsWith("/issues/")) {
      return seen(looks).events;
    }
    if (url.includes("/artifacts?")) {
      return { artifacts: artifacts.map((artifact, id) => ({ ...artifact, id, size_in_bytes: 1 })) };
    }
    return { jobs: seen(looks - 1).jobs.get(Number(url.split("/")[3])) };
  };
  return {
    api: { get, report: async () => JSON.stringify(text) },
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
  const fake = github({ seen: (look) => (look < 5 ? withCi({ status: "in_progress", conclusion: null }) : good) });
  expect(stateOf(await waitForChecks(self, checks, fake.api, fake.clock))).toBe("success");
  expect(fake.minutes()).toBe(2.5);
});

test("緑にする直前に読み直し、CI が流し直されていれば待つ", async () => {
  const fake = github({
    seen: (look) => (look === 1 ? withCi({ status: "queued", conclusion: null, run_attempt: 2 }) : good),
  });
  expect(stateOf(await waitForChecks(self, checks, fake.api, fake.clock))).toBe("success");
  expect(fake.minutes()).toBe(0.5);
});

test("緑にする直前にラベルを読み直し、外れていれば赤にする", async () => {
  const fake = github({ pull: (look) => (look === 0 ? pull : { ...pull, labels: [] }) });
  const rows = await waitForChecks(self, checks, fake.api, fake.clock);
  expect(details(rows, "failure")).toEqual(["種類のラベル: `Kind:` のラベルが無い"]);
});

test("ラベルが無ければ、CI の終わりを待たずに赤にする", async () => {
  const fake = github({
    seen: () => withCi({ status: "in_progress", conclusion: null }),
    pull: () => ({ ...pull, labels: [{ name: "Priority: Low" }] }),
  });
  expect(stateOf(await waitForChecks(self, checks, fake.api, fake.clock))).toBe("failure");
  expect(fake.minutes()).toBe(0);
});

test("古い run を流し直しても、コミットが変わっていれば赤にする", async () => {
  const fake = github({ pull: () => ({ ...pull, head: { sha: "bbb" } }) });
  const rows = await waitForChecks(self, checks, fake.api, fake.clock);
  expect(details(rows, "failure")).toEqual(["merge-ready: この実行が始まったあとに、PR のコミットが変わった"]);
});

test.each<[string, Fake]>([
  ["無い", { artifacts: [] }],
  ["前の回のものしか無い", { artifacts: [{ name: "evidence-report-2", expired: false }] }],
  ["期限が切れた", { artifacts: [{ name: "evidence-report-1", expired: true }] }],
  [
    "2 つある",
    {
      artifacts: [
        { name: "evidence-report-1", expired: false },
        { name: "evidence-report-1", expired: false },
      ],
    },
  ],
  ["別のコミットのもの", { report: { ...report, head: "bbb" } }],
])("evidence の成果物が%sなら赤にする", async (_, seen) => {
  const fake = github(seen);
  const rows = await waitForChecks(self, checks, fake.api, fake.clock);
  expect(details(rows, "failure")).toEqual(["evidence の事実: 合否を見た回の成果物が無いか、形かコミットが合わない"]);
});

test("evidence の事実と合わない申告を赤にする", async () => {
  const facts: Report["facts"] = { ...report.facts, areas: [{ area: "守り", paths: ["a.ts"] }] };
  const fake = github({ report: { ...report, facts } });
  expect(details(await waitForChecks(self, checks, fake.api, fake.clock), "failure")).toEqual([
    "人に聞く場所: 守りのファイルが変わった",
  ]);
});

test("API を一時的に読めなくても、読めるようになれば緑にする", async () => {
  const fake = github();
  let failures = 3;
  const get = async (url: string): Promise<unknown> => {
    if (failures-- > 0) {
      throw new Error("403 rate limit");
    }
    return fake.api.get(url);
  };
  expect(stateOf(await waitForChecks(self, checks, { ...fake.api, get }, fake.clock))).toBe("success");
});

test("API を読めないまま上限に達したら赤にし、読めなかったことを書く", async () => {
  const fake = github();
  const rows = await waitForChecks(
    self,
    checks,
    { ...fake.api, get: () => Promise.reject(new Error("502 /x")) },
    fake.clock,
  );
  expect(details(rows, "failure")).toEqual([
    "merge-ready: 45 分待っても合否が決まらなかった(最後は GitHub の API を読めなかった)",
  ]);
});

test("CI が始まらないまま上限に達したら赤にし、どれが始まらないかを残す", async () => {
  const fake = github({ seen: () => ({ ...good, runs: good.runs.slice(1) }) });
  const rows = await waitForChecks(self, checks, fake.api, fake.clock);
  expect(stateOf(rows)).toBe("failure");
  expect(details(rows, "waiting")).toEqual(["ci.yml: 始まっていない"]);
  expect(fake.minutes()).toBe(limitMinutes);
});

test("待っているあいだに PR が閉じたら、上限まで待たずに終える", async () => {
  const fake = github({ seen: () => withCi({ pull_requests: [] }), pull: () => ({ ...pull, state: "closed" }) });
  expect(stateOf(await waitForChecks(self, checks, fake.api, fake.clock))).toBe("failure");
  expect(fake.minutes()).toBe(0);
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

test("merge-ready.yml の一覧が、ci.yml と security.yml の job と合う", () => {
  const listed = (workflow("merge-ready.yml")["merge-ready"]?.steps ?? []).flatMap(({ env }) => env?.["CHECKS"] ?? []);
  const names = (file: string): string[] =>
    Object.entries(workflow(file)).flatMap(([id, { name, strategy }]) =>
      strategy === undefined
        ? [name ?? id]
        : strategy.matrix.os.map((os) => name?.replace("${{ matrix.os }}", os) ?? `${id} (${os})`),
    );
  expect(listed.map((text) => checksSchema.parse(JSON.parse(text)))).toEqual([
    { "ci.yml": names("ci.yml"), "evidence.yml": ["evidence"], "security.yml": names("security.yml") },
  ]);
  expect(names("evidence.yml")).toContain("evidence");
  // 同じ名前の検査が 2 つあると、どちらが本当か分からない
  expect(names("evidence.yml")).not.toContain("merge-ready");
});

test("job の時間切れより先に、理由を出して終わる", () => {
  expect(workflow("merge-ready.yml")["merge-ready"]?.["timeout-minutes"]).toBeGreaterThan(limitMinutes + 1);
});
