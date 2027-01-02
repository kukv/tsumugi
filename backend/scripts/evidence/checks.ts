// merge-ready の判定。同じ PR の同じコミットの検査が全部通ったかを、GitHub の API の答えから決める。
// 分からないもの(落ちた、取り消された、飛ばされた、始まらない、名前が無い、読めない)は緑にしない。
import { z } from "zod";

const pullSchema = z.object({
  number: z.number(),
  state: z.string(),
  body: z.string().nullable(),
  head: z.object({ sha: z.string() }),
  base: z.object({ ref: z.string() }),
});

export const eventSchema = z.object({ pull_request: pullSchema });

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

const issueEventSchema = z.object({ event: z.string(), created_at: z.string() });

export type Pull = z.infer<typeof pullSchema>;
export type Run = z.infer<typeof runSchema>;
export type Job = z.infer<typeof jobSchema>;
export type IssueEvent = z.infer<typeof issueEventSchema>;

// Checks はワークフローのファイル名ごとの、通っているべき job の名前。evidence.yml に置く
export const checksSchema = z.record(z.string(), z.array(z.string()).min(1));

export type Checks = z.infer<typeof checksSchema>;

// Self は、判定している run と、それが始まったときの PR
export interface Self {
  readonly runId: number;
  readonly attempt: number;
  readonly pull: Pull;
}

export interface Seen {
  readonly ownJobs: readonly Job[];
  readonly runs: readonly Run[];
  // 終わった run の job。鍵は run の ID
  readonly jobs: ReadonlyMap<number, readonly Job[]>;
  readonly events: readonly IssueEvent[];
}

export interface Row {
  readonly name: string;
  readonly state: "success" | "waiting" | "failure";
  readonly detail: string;
  readonly url?: string | undefined;
  // 緑にするために、次にすること
  readonly next?: string;
}

export type State = Row["state"];

export function stateOf(rows: readonly Row[]): State {
  if (rows.some(({ state }) => state === "failure")) {
    return "failure";
  }
  return rows.length === 0 || rows.some(({ state }) => state === "waiting") ? "waiting" : "success";
}

export function judge(self: Self, checks: Checks, seen: Seen): Row[] {
  return [
    evidenceRow(self, seen.ownJobs),
    ...Object.keys(checks).flatMap((file) => workflowRows(self, file, checks[file] ?? [], seen)),
  ];
}

function evidenceRow(self: Self, jobs: readonly Job[]): Row {
  const job = jobs.find(({ name }) => name === "evidence");
  if (job === undefined || job.status !== "completed") {
    return { name: "evidence", state: "waiting", detail: "終わっていない", url: job?.html_url ?? undefined };
  }
  const url = job.html_url ?? undefined;
  return job.conclusion === "success"
    ? { name: "evidence", state: "success", detail: "success", url }
    : {
        name: "evidence",
        state: "failure",
        detail: job.conclusion ?? "不明",
        url,
        next:
          "この実行の要約の「証拠の検査」にある「直すこと」を直す。本文なら編集、コードなら push で、自動で流れ直す。" +
          `たまたま落ちたのなら ${rerun(self.runId)} で流し直す。`,
      };
}

function workflowRows(self: Self, file: string, names: readonly string[], seen: Seen): Row[] {
  const same = seen.runs.filter(
    (run) =>
      run.path === `.github/workflows/${file}` &&
      // security は定期実行と main の push でも流れる
      run.event === "pull_request" &&
      run.head_sha === self.pull.head.sha &&
      run.pull_requests.some(({ number }) => number === self.pull.number),
  );
  if (same.some((run) => run.pull_requests.some(({ number }) => number !== self.pull.number))) {
    return [
      {
        name: file,
        state: "failure",
        detail: "同じブランチから開いた PR が 2 つ以上あり、どの PR の結果か見分けられない",
        next: "ほかの PR を閉じてから、この PR を閉じて開き直す。",
      },
    ];
  }

  const since = restartedAt(seen.events);
  const run = same
    .filter(({ created_at }) => since === undefined || Date.parse(created_at) >= Date.parse(since.created_at))
    .toSorted((a, b) => b.id - a.id)[0];
  if (run === undefined) {
    // マージ先の変更では CI が流れない。このコミットの前の結果は、前のマージ先のもの
    return since !== undefined && isBaseChange(since) && same.length > 0
      ? [
          {
            name: file,
            state: "failure",
            detail: "マージ先を変えたあとに流れていない",
            next: "PR を閉じて開き直すか、push する。",
          },
        ]
      : [{ name: file, state: "waiting", detail: "始まっていない" }];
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
      next: `job の名前を変えたか消したなら、evidence.yml の CHECKS を ${file} に合わせる。`,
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
    "ログを見て、コードの不具合なら直して push する。たまたま落ちたか取り消されたのなら、" +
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

// outdated は、run が始まったあとに PR が変わっていれば、変わったものを返す。古い run の流し直しを緑にしないため
export function outdated(before: Pull, now: Pull): string | undefined {
  const changed = [
    ...(before.head.sha === now.head.sha ? [] : ["コミット"]),
    ...(before.base.ref === now.base.ref ? [] : ["マージ先"]),
    ...((before.body ?? "") === (now.body ?? "") ? [] : ["本文"]),
    ...(now.state === "open" ? [] : ["状態(閉じた)"]),
  ];
  return changed.length === 0 ? undefined : changed.join("、");
}

export interface Clock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

// job の timeout-minutes より短くする。逆だと、理由を出す前に切られる
export const limitMinutes = 45;

// waitForChecks は、合否が決まるまで 30 秒ごとに見る。get は API のパスを読む。読めないあいだは待ち続ける。
export async function waitForChecks(
  self: Self,
  checks: Checks,
  get: (path: string) => Promise<unknown>,
  clock: Clock,
): Promise<Row[]> {
  const finished = new Map<string, readonly Job[]>();

  const readJobs = async (id: number, attempt: number): Promise<Job[]> =>
    z.object({ jobs: z.array(jobSchema) }).parse(await get(`/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`))
      .jobs;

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

  const look = async (events: readonly IssueEvent[]): Promise<Row[]> => {
    const { workflow_runs: runs } = z
      .object({ workflow_runs: z.array(runSchema) })
      .parse(await get(`/actions/runs?event=pull_request&head_sha=${self.pull.head.sha}&per_page=100`));
    const jobs = new Map<number, readonly Job[]>();
    for (const run of runs) {
      if (run.status !== "completed" || !Object.keys(checks).some((file) => run.path.endsWith(`/${file}`))) {
        continue;
      }
      const key = `${run.id}/${run.run_attempt}`;
      const read = finished.get(key) ?? (await readJobs(run.id, run.run_attempt));
      if (read.every(({ conclusion }) => conclusion !== null)) {
        finished.set(key, read);
      }
      jobs.set(run.id, read);
    }
    return judge(self, checks, { ownJobs: await readJobs(self.runId, self.attempt), runs, jobs, events });
  };

  const readPull = async (): Promise<Pull> => pullSchema.parse(await get(`/pulls/${self.pull.number}`));

  const deadline = clock.now() + limitMinutes * 60_000;
  let rows: Row[] = [];
  let events: IssueEvent[] | undefined;
  let problem: string | undefined;
  while (clock.now() < deadline) {
    problem = undefined;
    try {
      events ??= await readEvents();
      rows = await look(events);
      if (stateOf(rows) === "success") {
        // 緑にする直前に、全部を読み直す
        events = await readEvents();
        rows = await look(events);
        if (stateOf(rows) === "success") {
          const changed = outdated(self.pull, await readPull());
          return changed === undefined ? rows : [...rows, outdatedRow(changed)];
        }
      }
      if (stateOf(rows) === "failure") {
        return rows;
      }
      // 閉じた PR の run には PR の番号が付かず、いつまでも見つからない
      if (rows.some(({ url, name }) => url === undefined && name !== "evidence")) {
        const pull = await readPull();
        if (pull.state !== "open") {
          return [...rows, outdatedRow("状態(閉じた)")];
        }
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
      detail:
        `${limitMinutes} 分待っても合否が決まらなかった` +
        (problem === undefined ? "" : `(最後は GitHub の API を読めなかった: ${problem})`),
      next: `終わっていない検査が終わるか始まるのを確かめてから、${rerun(self.runId)} で merge-ready を流し直す。始まらないなら、PR を閉じて開き直す。`,
    },
  ];
}

function outdatedRow(changed: string): Row {
  return {
    name: "merge-ready",
    state: "failure",
    detail: `この実行が始まったあとに、PR の${changed}が変わった`,
    next: "この実行は流し直さず、変えたあとに始まった新しい evidence の実行を見る。",
  };
}

export function summary(rows: readonly Row[]): string {
  const state = stateOf(rows);
  const todo = [
    ...new Set(rows.flatMap(({ state: s, next }) => (s === "failure" && next !== undefined ? [next] : []))),
  ];
  const result = (row: Row): string =>
    `${row.state === "success" ? "✅" : row.state === "failure" ? "❌" : "⏳"} ${row.detail.replace(/[|\r\n]+/g, " ")}`;
  return [
    `## merge-ready: ${state === "success" ? "合格" : "不合格"}`,
    ...(todo.length === 0 ? [] : ["### 緑にするには", todo.map((next) => `- ${next}`).join("\n")]),
    [
      "| 検査 | 結果 |",
      "|---|---|",
      ...rows.map((row) => `| ${row.url === undefined ? row.name : `[${row.name}](${row.url})`} | ${result(row)} |`),
    ].join("\n"),
    "",
  ].join("\n\n");
}
