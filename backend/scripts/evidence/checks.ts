// merge-ready の判定。同じ PR の同じコミットの検査が全部通り、申告が事実と合うかを、GitHub の API の答えから決める。
// 分からないもの(落ちた、取り消された、飛ばされた、始まらない、名前が無い、読めない)は緑にしない。
import { z } from "zod";
import { declarationRows } from "./declaration";
import { type Finding, item } from "./format";
import { type Report, reportSchema } from "./judge";

const pullSchema = z.object({
  number: z.number(),
  state: z.string(),
  body: z.string().nullable(),
  user: z.object({ type: z.string() }),
  labels: z.array(z.object({ name: z.string() })),
  head: z.object({ sha: z.string() }),
  base: z.object({ ref: z.string() }),
});

// イベントの中身のラベルと本文は、作った直後や流し直したときに古いので読まない
export const eventSchema = z.object({
  pull_request: pullSchema.pick({ number: true, head: true, base: true }),
});

const runSchema = z.object({
  id: z.number(),
  path: z.string(),
  event: z.string(),
  head_sha: z.string(),
  run_attempt: z.number(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string(),
  pull_requests: z.array(z.object({ number: z.number() })),
});

const jobSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.string().nullable(),
});

const artifactSchema = z.object({ id: z.number(), name: z.string(), expired: z.boolean(), size_in_bytes: z.number() });

const issueEventSchema = z.object({ event: z.string(), created_at: z.string() });

export type Pull = z.infer<typeof pullSchema>;
export type Run = z.infer<typeof runSchema>;
export type Job = z.infer<typeof jobSchema>;
export type IssueEvent = z.infer<typeof issueEventSchema>;

// Checks はワークフローのファイル名ごとの、通っているべき job の名前。merge-ready.yml に置く
export const checksSchema = z.record(z.string(), z.array(z.string()).min(1));

export type Checks = z.infer<typeof checksSchema>;

// Self は、判定している run と、それが始まったときの PR
export interface Self {
  readonly runId: number;
  readonly pull: z.infer<typeof eventSchema>["pull_request"];
}

export interface Seen {
  readonly runs: readonly Run[];
  // 終わった run の job。鍵は run の ID
  readonly jobs: ReadonlyMap<number, readonly Job[]>;
  readonly events: readonly IssueEvent[];
}

export interface Row {
  readonly name: string;
  readonly state: "success" | "waiting" | "failure";
  // detail と next には、PR から来た文字を入れない
  readonly detail: string;
  readonly url?: string | undefined;
  // 緑にするために、次にすること
  readonly next?: string | undefined;
  // PR から来た文字を含みうるもの。逃がして出す
  readonly findings?: readonly Finding[];
}

export type State = Row["state"];

export function stateOf(rows: readonly Row[]): State {
  if (rows.some(({ state }) => state === "failure")) {
    return "failure";
  }
  return rows.length === 0 || rows.some(({ state }) => state === "waiting") ? "waiting" : "success";
}

const notStarted = "始まっていない";

export function judge(self: Self, checks: Checks, seen: Seen): Row[] {
  return Object.keys(checks).flatMap((file) => workflowRows(self, file, checks[file] ?? [], seen));
}

// latestRun は、この PR の今のコミットの、いちばん新しい run。使えるものが無ければ、その理由の行を返す
export function latestRun(self: Self, file: string, seen: Pick<Seen, "runs" | "events">): Run | Row {
  const same = seen.runs.filter(
    (run) =>
      run.path === `.github/workflows/${file}` &&
      // security は定期実行と main の push でも流れる
      run.event === "pull_request" &&
      run.head_sha === self.pull.head.sha &&
      run.pull_requests.some(({ number }) => number === self.pull.number),
  );
  if (same.some((run) => run.pull_requests.some(({ number }) => number !== self.pull.number))) {
    return {
      name: file,
      state: "failure",
      detail: "同じブランチから開いた PR が 2 つ以上あり、どの PR の結果か見分けられない",
      next: "ほかの PR を閉じてから、この PR を閉じて開き直す。",
    };
  }

  const since = restartedAt(seen.events);
  const run = same
    .filter(({ created_at }) => since === undefined || Date.parse(created_at) >= Date.parse(since.created_at))
    .toSorted((a, b) => b.id - a.id)[0];
  if (run !== undefined) {
    return run;
  }
  // マージ先の変更では検査が流れない。このコミットの前の結果は、前のマージ先のもの
  return since !== undefined && isBaseChange(since) && same.length > 0
    ? {
        name: file,
        state: "failure",
        detail: "マージ先を変えたあとに流れていない",
        next: "PR を閉じて開き直すか、push する。",
      }
    : { name: file, state: "waiting", detail: notStarted };
}

function workflowRows(self: Self, file: string, names: readonly string[], seen: Seen): Row[] {
  const run = latestRun(self, file, seen);
  if ("state" in run) {
    return [run];
  }
  if (run.status !== "completed") {
    return [{ name: file, state: "waiting", detail: "終わっていない", url: run.html_url }];
  }

  const jobs = seen.jobs.get(run.id) ?? [];
  const rows = names.map((name) => jobRow(self, file, run, name, jobs));
  // 一覧に無い job が落ちたとき
  if (run.conclusion !== "success" && stateOf(rows) === "success") {
    rows.push({
      name: file,
      state: "failure",
      detail: run.conclusion ?? "不明",
      url: run.html_url,
      next: retry(self, run),
    });
  }
  return rows;
}

function jobRow(self: Self, file: string, run: Run, name: string, jobs: readonly Job[]): Row {
  const found = jobs.filter((job) => job.name === name);
  const label = `${file} の ${name}`;
  if (found.length === 0) {
    return {
      name: label,
      state: "failure",
      detail: "この名前の job が無い",
      url: run.html_url,
      next: `job の名前を変えたか消したなら、merge-ready.yml の CHECKS を ${file} に合わせる。`,
    };
  }
  const bad = found.find(({ conclusion }) => conclusion !== "success");
  const url = (bad ?? found[0])?.html_url ?? run.html_url;
  if (bad === undefined) {
    return { name: label, state: "success", detail: "success", url };
  }
  // run が終わったのに job の結果がまだ読めないのは、API の遅れ
  if (bad.conclusion === null) {
    return { name: label, state: "waiting", detail: "結果がまだ読めない", url };
  }
  return {
    name: label,
    state: "failure",
    detail: bad.conclusion,
    url,
    next: bad.conclusion === "skipped" ? "飛ばされずに流れるように直して push する。" : retry(self, run),
  };
}

function retry(self: Self, run: Run): string {
  return (
    "要約とログを見て、コードの不具合なら直して push する。たまたま落ちたか取り消されたのなら、" +
    `${rerun(run.id)} で落ちた job を流し直し、続けて ${rerun(self.runId)} で merge-ready も流し直す` +
    "(merge-ready は自動では流れ直さない。流し直した job の終わりは merge-ready が待つ)。"
  );
}

function rerun(runId: number): string {
  return `\`gh run rerun ${runId} --failed\`(画面では Re-run failed jobs)`;
}

// restartedAt は、同じコミットのまま検査をやり直すべき出来事のうち、いちばん新しいもの。これより前に作られた run は使わない。
// force push は、前に見たコミットに戻したとき、前の結果を使わないため
function restartedAt(events: readonly IssueEvent[]): IssueEvent | undefined {
  return events
    .filter((event) => isBaseChange(event) || event.event === "reopened" || event.event === "head_ref_force_pushed")
    .toSorted((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}

function isBaseChange({ event }: IssueEvent): boolean {
  return event === "base_ref_changed" || event === "automatic_base_change_succeeded";
}

// outdated は、run が始まったあとに PR が変わっていれば、変わったものを返す。古い run の流し直しを緑にしないため。
// ラベルと本文は、いつも今のものを読むので比べない
export function outdated(before: Self["pull"], now: Pull): string | undefined {
  const changed = [
    ...(before.head.sha === now.head.sha ? [] : ["コミット"]),
    ...(before.base.ref === now.base.ref ? [] : ["マージ先"]),
    ...(now.state === "open" ? [] : ["状態(閉じた)"]),
  ];
  return changed.length === 0 ? undefined : changed.join("、");
}

export const reportName = (attempt: number): string => `evidence-report-${attempt}`;

// readReport は、成果物の中身が、合否を見た run の同じ回の、同じコミットの事実であることを確かめる。違えば undefined
export function readReport(text: string, run: Run): Report | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const { data } = reportSchema.safeParse(json);
  return data !== undefined && data.runId === run.id && data.attempt === run.run_attempt && data.head === run.head_sha
    ? data
    : undefined;
}

export interface Api {
  // API のパスを読む。読めなければ投げる
  readonly get: (path: string) => Promise<unknown>;
  // 成果物の中の report.json を読む。取れなければ投げ、中身が壊れていれば空を返す
  readonly report: (artifactId: number) => Promise<string>;
}

export interface Clock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

// job の timeout-minutes より短くする。逆だと、理由を出す前に切られる
export const limitMinutes = 45;

const evidenceFile = "evidence.yml";

// waitForChecks は、合否が決まるまで 30 秒ごとに見る。API を読めないあいだは待ち続ける。
export async function waitForChecks(self: Self, checks: Checks, api: Api, clock: Clock): Promise<Row[]> {
  const { get } = api;
  const finished = new Map<string, readonly Job[]>();
  const reports = new Map<string, Report>();

  const readJobs = async ({ id, run_attempt }: Run): Promise<Job[]> =>
    z
      .object({ jobs: z.array(jobSchema) })
      .parse(await get(`/actions/runs/${id}/attempts/${run_attempt}/jobs?per_page=100`)).jobs;

  const readEvents = async (): Promise<IssueEvent[]> => {
    const events: IssueEvent[] = [];
    for (let page = 1; ; page++) {
      const part = z
        .array(issueEventSchema)
        .parse(await get(`/issues/${self.pull.number}/events?per_page=100&page=${page}`));
      events.push(...part);
      if (part.length < 100) {
        return events;
      }
    }
  };

  const readPull = async (): Promise<Pull> => pullSchema.parse(await get(`/pulls/${self.pull.number}`));

  // 合否を見たのと同じ run の、同じ回の成果物だけを読む
  const reportOf = async (run: Run): Promise<Report | undefined> => {
    const key = `${run.id}/${run.run_attempt}`;
    const known = reports.get(key);
    if (known !== undefined) {
      return known;
    }
    const name = reportName(run.run_attempt);
    const { artifacts } = z
      .object({ artifacts: z.array(artifactSchema) })
      .parse(await get(`/actions/runs/${run.id}/artifacts?name=${name}&per_page=100`));
    const [artifact, ...others] = artifacts.filter((found) => found.name === name && !found.expired);
    if (artifact === undefined || others.length > 0 || artifact.size_in_bytes > 10_000_000) {
      return undefined;
    }
    const report = readReport(await api.report(artifact.id), run);
    if (report !== undefined) {
      reports.set(key, report);
    }
    return report;
  };

  const look = async (pull: Pull, events: readonly IssueEvent[]): Promise<Row[]> => {
    const { workflow_runs: runs } = z
      .object({ workflow_runs: z.array(runSchema) })
      .parse(await get(`/actions/runs?event=pull_request&head_sha=${self.pull.head.sha}&per_page=100`));
    const jobs = new Map<number, readonly Job[]>();
    for (const file of Object.keys(checks)) {
      const run = latestRun(self, file, { runs, events });
      if ("state" in run || run.status !== "completed") {
        continue;
      }
      const key = `${run.id}/${run.run_attempt}`;
      const read = finished.get(key) ?? (await readJobs(run));
      if (read.every(({ conclusion }) => conclusion !== null)) {
        finished.set(key, read);
      }
      jobs.set(run.id, read);
    }
    const seen: Seen = { runs, jobs, events };
    const rows = judge(self, checks, seen);

    const evidence = latestRun(self, evidenceFile, seen);
    const passed = stateOf(workflowRows(self, evidenceFile, checks[evidenceFile] ?? [], seen)) === "success";
    if ("state" in evidence || !passed) {
      return [...declarationRows(pull, undefined), ...rows];
    }
    const report = await reportOf(evidence);
    return report === undefined
      ? [...declarationRows(pull, undefined), ...rows, noReportRow(evidence)]
      : [...declarationRows(pull, report), ...rows];
  };

  const deadline = clock.now() + limitMinutes * 60_000;
  let rows: Row[] = [];
  let first: { pull: Pull; events: IssueEvent[] } | undefined;
  let problem: string | undefined;
  while (clock.now() < deadline) {
    problem = undefined;
    try {
      first ??= { pull: await readPull(), events: await readEvents() };
      rows = await look(first.pull, first.events);
      if (stateOf(rows) === "success") {
        // 緑にする直前に、全部を読み直す
        const events = await readEvents();
        const pull = await readPull();
        first = { pull, events };
        rows = await look(pull, events);
        const changed = outdated(self.pull, pull);
        if (changed !== undefined) {
          return [...rows, outdatedRow(changed)];
        }
      }
      if (stateOf(rows) !== "waiting") {
        return rows;
      }
      // 閉じた PR の run には PR の番号が付かず、いつまでも見つからない
      if (rows.some(({ detail }) => detail === notStarted) && (await readPull()).state !== "open") {
        return [...rows, outdatedRow("状態(閉じた)")];
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    await clock.sleep(problem === undefined ? 30_000 : 60_000);
  }
  return [
    ...rows,
    {
      name: "merge-ready",
      state: "failure",
      detail: `${limitMinutes} 分待っても合否が決まらなかった${problem === undefined ? "" : "(最後は GitHub の API を読めなかった)"}`,
      next: `終わっていない検査が終わるか始まるのを確かめてから、${rerun(self.runId)} で merge-ready を流し直す。始まらないなら、PR を閉じて開き直す。`,
      ...(problem === undefined ? {} : { findings: [{ message: problem }] }),
    },
  ];
}

function noReportRow(run: Run): Row {
  return {
    name: "evidence の事実",
    state: "failure",
    detail: "合否を見た回の成果物が無いか、形かコミットが合わない",
    url: run.html_url,
    next: `\`gh run rerun ${run.id}\`(画面では Re-run all jobs)で evidence を全部流し直し、終わってから merge-ready を流し直す。`,
  };
}

function outdatedRow(changed: string): Row {
  return {
    name: "merge-ready",
    state: "failure",
    detail: `この実行が始まったあとに、PR の${changed}が変わった`,
    next: "この実行は流し直さず、変えたあとに始まった新しい merge-ready の実行を見る。",
  };
}

export function summary(rows: readonly Row[]): string {
  const state = stateOf(rows);
  const todo = [
    ...new Set(rows.flatMap(({ state: s, next }) => (s === "failure" && next !== undefined ? [next] : []))),
  ];
  const failures = rows.flatMap((row) => (row.state === "failure" ? (row.findings ?? []) : []));
  const notes = rows.flatMap((row) => (row.state === "failure" ? [] : (row.findings ?? [])));
  const result = (row: Row): string =>
    `${row.state === "success" ? "✅" : row.state === "failure" ? "❌" : "⏳"} ${row.detail.replace(/[|\r\n]+/g, " ")}`;
  return [
    `## merge-ready: ${state === "success" ? "合格" : "不合格"}`,
    ...(todo.length === 0 ? [] : ["### 緑にするには", todo.map((next) => `- ${next}`).join("\n")]),
    ...(failures.length === 0 ? [] : ["### 止めた所", failures.map(item).join("\n")]),
    [
      "| 検査 | 結果 |",
      "|---|---|",
      ...rows.map((row) => `| ${row.url === undefined ? row.name : `[${row.name}](${row.url})`} | ${result(row)} |`),
    ].join("\n"),
    ...(notes.length === 0 ? [] : ["### 記録", notes.map(item).join("\n")]),
    "",
  ].join("\n\n");
}
