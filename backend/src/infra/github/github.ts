// gh コマンドで PR と CI の状況を調べ、PR を作る infra(Go の internal/infra/github に当たる)。
import type * as appoutcome from "../../app/outcome/service";
import type * as branch from "../../domain/branch/branch";
import { ConflictError, quote } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus, message, withTimeout } from "../proc/proc";
import * as remoteImpl from "./remote";

// timeout は gh を待つ上限。
const timeout = 30_000;
// gh が終わったあと、子が受け継いだ出力が閉じられるのを待つ上限(2 秒)は proc の run が持つ。

// gh を実行して標準出力を返す関数(テストで差し替える)。
export type Run = (args: readonly string[], signal?: AbortSignal) => Promise<string>;

// GitHub は gh コマンドで PR を扱う。
export class GitHub implements appoutcome.GitHub {
  private readonly run: Run;

  constructor(run: Run = ghRun) {
    this.run = run;
  }

  // pullRequests は head の PR を、閉じたものも含めて返す。fork の同じ名前のブランチの PR は除く。
  async pullRequests(r: outcome.Remote, head: branch.Name, signal?: AbortSignal): Promise<outcome.PullRequest[]> {
    const out = await this.run(
      [
        "pr",
        "list",
        "-R",
        r.slug(),
        "--head",
        head.toString(),
        "--state",
        "all",
        "--limit",
        "30",
        "--json",
        "number,url,title,state,isDraft,reviewDecision,isCrossRepository,createdAt,statusCheckRollup",
      ],
      signal,
    );
    let rows: PrRow[];
    try {
      rows = decodeRows(out);
    } catch (e) {
      throw new Error(`gh pr list の出力を読めません: ${message(e)}`, { cause: e });
    }
    const prs: outcome.PullRequest[] = [];
    for (const row of rows) {
      if (row.isCrossRepository) continue;
      try {
        prs.push(pullRequest(row));
      } catch (e) {
        throw new Error(`gh pr list の出力を読めません: PR #${row.number}: ${message(e)}`, { cause: e });
      }
    }
    return prs;
  }

  // createPullRequest は push 済みの head から base への PR を作る。
  async createPullRequest(
    r: outcome.Remote,
    head: branch.Name,
    base: branch.Name,
    title: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // --head があると、gh は push も fork もせず、聞いてもこない。
    await this.run(
      [
        "pr",
        "create",
        "-R",
        r.slug(),
        "--head",
        head.toString(),
        "--base",
        base.toString(),
        "--title",
        title,
        "--body",
        body,
      ],
      signal,
    );
  }

  // 本体は Go と同じ名前のファイル(remote.ts)にある。
  remote(repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote> {
    return remoteImpl.remote(this.run, repoDir, signal);
  }
}

// ghRun は gh を実行して標準出力を返す。失敗は、gh の理由を残して ConflictError で包む。
// 時間切れは理由を「タイムアウト」にする。取り消し(時間切れでないもの)は包まずに signal.reason で投げる。
async function ghRun(args: readonly string[], signal?: AbortSignal): Promise<string> {
  const ctx = withTimeout(signal, timeout);
  let reason: string;
  try {
    const r = await proc.run("gh", args, { env: { GH_PROMPT_DISABLED: "1" }, signal: ctx });
    if (r.code === 0) return r.stdout;
    reason = trimSpace(r.stderr);
    if (reason === "") reason = exitStatus(r.code);
  } catch (e) {
    if (!ctx.aborted) {
      // 起動できなかった。標準エラーは無いので、起動の失敗の文を理由にする
      throw new ConflictError(`GitHub とやり取りできませんでした: ${message(e)}`, { cause: e });
    }
    if (nameOf(ctx.reason) !== "TimeoutError") throw e;
    reason = "時間内に返事がありませんでした（タイムアウト）";
  }
  throw new ConflictError(`GitHub とやり取りできませんでした: ${reason}`);
}

function nameOf(e: unknown): string {
  return e instanceof Error || e instanceof DOMException ? e.name : "";
}

// PrRow は gh pr list --json の 1 件(Go の prRow)。
type PrRow = {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: string;
  readonly isDraft: boolean;
  readonly reviewDecision: string;
  readonly isCrossRepository: boolean;
  readonly createdAt: Date;
  readonly statusCheckRollup: readonly CheckRow[];
};

// CheckRow は statusCheckRollup の 1 件。CheckRun と StatusContext の項目が混ざる(Go の checkRow)。
export type CheckRow = {
  readonly __typename?: string;
  readonly name?: string; // CheckRun
  readonly workflowName?: string; // CheckRun
  readonly status?: string; // CheckRun
  readonly conclusion?: string; // CheckRun
  readonly context?: string; // StatusContext
  readonly state?: string; // StatusContext
  readonly startedAt?: string; // 待ち行列では空のことがある
};

// Go の time.Time のゼロ値(createdAt が無いときの値)。
const zeroTime = "0001-01-01T00:00:00Z";

// decodeRows は gh pr list の出力を、Go の json.Unmarshal と同じく項目の型を確かめて読む。
// 無い項目と null はゼロ値にし、知らない項目は無視する。
function decodeRows(out: string): PrRow[] {
  const raw: unknown = JSON.parse(out);
  if (raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("cannot unmarshal into []prRow");
  return raw.map((v): PrRow => {
    const o = object(v, "prRow");
    const created = field(o, "createdAt", "string", zeroTime);
    return {
      number: integer(o, "number"),
      url: field(o, "url", "string", ""),
      title: field(o, "title", "string", ""),
      state: field(o, "state", "string", ""),
      isDraft: field(o, "isDraft", "boolean", false),
      reviewDecision: field(o, "reviewDecision", "string", ""),
      isCrossRepository: field(o, "isCrossRepository", "boolean", false),
      createdAt: parseTime(created),
      statusCheckRollup: list(o, "statusCheckRollup").map((c): CheckRow => {
        const r = object(c, "checkRow");
        return {
          __typename: field(r, "__typename", "string", ""),
          name: field(r, "name", "string", ""),
          workflowName: field(r, "workflowName", "string", ""),
          status: field(r, "status", "string", ""),
          conclusion: field(r, "conclusion", "string", ""),
          context: field(r, "context", "string", ""),
          state: field(r, "state", "string", ""),
          startedAt: field(r, "startedAt", "string", ""),
        };
      }),
    };
  });
}

type Obj = Readonly<Record<string, unknown>>;

function object(v: unknown, what: string): Obj {
  if (v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error(`cannot unmarshal into ${what}`);
  return v as Obj;
}

function field<T extends string | boolean>(o: Obj, key: string, type: "string" | "boolean", zero: T): T {
  const v = o[key];
  if (v === undefined || v === null) return zero;
  if (typeof v !== type) throw new Error(`cannot unmarshal into field ${key} of type ${type}`);
  return v as T;
}

function integer(o: Obj, key: string): number {
  const v = o[key];
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Error(`cannot unmarshal into field ${key} of type int`);
  return v;
}

function list(o: Obj, key: string): unknown[] {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`cannot unmarshal into field ${key} of type []checkRow`);
  return v;
}

// Go の time.Parse(time.RFC3339, s) で読める形(秒の小数とタイムゾーンのずれを含む)。
const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function parseTime(s: string): Date {
  const t = rfc3339.test(s) ? new Date(s) : new Date(Number.NaN);
  if (Number.isNaN(t.getTime())) throw new Error(`parsing time ${quote(s)} as RFC3339`);
  return t;
}

function pullRequest(p: PrRow): outcome.PullRequest {
  const state = stateOf(p.state, p.isDraft);
  const checks = p.statusCheckRollup.map(check);
  return {
    number: p.number,
    url: p.url,
    title: p.title,
    state,
    review: reviewOf(p.reviewDecision),
    ci: outcome.summarize(checks),
    createdAt: p.createdAt,
  };
}

export function stateOf(state: string, draft: boolean): outcome.State {
  switch (state) {
    case "MERGED":
      return outcome.stateMerged;
    case "CLOSED":
      return outcome.stateClosed;
    case "OPEN":
      return draft ? outcome.stateDraft : outcome.stateOpen;
    default:
      throw new Error(`知らない state ${quote(state)}`);
  }
}

export function reviewOf(decision: string): outcome.Review {
  switch (decision) {
    case "APPROVED":
      return outcome.reviewApproved;
    case "CHANGES_REQUESTED":
      return outcome.reviewChangesRequested;
    case "REVIEW_REQUIRED":
      return outcome.reviewRequired;
    default:
      return outcome.reviewNone;
  }
}

// check は statusCheckRollup の 1 件を domain の Check にする(Go の checkRow.check)。
export function check(c: CheckRow): outcome.Check {
  let name: string;
  let result: outcome.Result;
  switch (c.__typename) {
    case "CheckRun":
      name = `${c.workflowName ?? ""}/${c.name ?? ""}`;
      result = checkRunResult(c.status ?? "", c.conclusion ?? "");
      break;
    case "StatusContext":
      name = c.context ?? "";
      result = statusContextResult(c.state ?? "");
      break;
    default:
      throw new Error(`知らない種類のチェック ${quote(c.__typename ?? "")}`);
  }
  const startedAt = c.startedAt ?? "";
  if (startedAt === "") return new outcome.Check({ name, result });
  let started: Date;
  try {
    started = parseTime(startedAt);
  } catch (e) {
    throw new Error(`startedAt: ${message(e)}`, { cause: e });
  }
  return new outcome.Check({ name, result, startedAt: started });
}

function checkRunResult(status: string, conclusion: string): outcome.Result {
  if (status !== "COMPLETED") return outcome.resultPending;
  switch (conclusion) {
    case "SUCCESS":
    case "NEUTRAL":
    case "SKIPPED":
      return outcome.resultSuccess;
    default:
      return outcome.resultFailure;
  }
}

function statusContextResult(state: string): outcome.Result {
  switch (state) {
    case "SUCCESS":
      return outcome.resultSuccess;
    case "PENDING":
    case "EXPECTED":
      return outcome.resultPending;
    default:
      return outcome.resultFailure;
  }
}
