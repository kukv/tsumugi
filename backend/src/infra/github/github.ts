// gh コマンドで PR と CI の状況を調べる infra。
import type * as appoutcome from "../../app/outcome/service";
import type * as branch from "../../domain/branch/branch";
import { ConflictError, errorText, quote } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { errorName, exitStatus, withTimeout } from "../proc/proc";
import * as remoteImpl from "./remote";

// timeout は gh の 1 回を待つ上限。ふだんは 1 秒ほどで終わる。
const timeout = 10_000;
// attempts は、時間切れか、GitHub から応答を受け取れなかったときに gh を流す回数(最初の 1 回を含む)。
const attempts = 2;
// noResponse は、gh が GitHub から応答を受け取れなかったとき(接続の時間切れや切断)に出す文の形。
// 例: Post "https://api.github.com/graphql": dial tcp 192.0.2.1:443: connect: operation timed out
// GitHub が応答した失敗(HTTP 502 など)は、この形にならない。
const noResponse = /\b(?:Get|Post) "https?:\/\/[^"]*": /;
// gh が終わったあと、子が受け継いだ出力が閉じられるのを待つ上限(2 秒)は proc の run が持つ。

// gh を実行して標準出力を返す関数(テストで差し替える)。
export type Run = (args: readonly string[], signal?: AbortSignal) => Promise<string>;

// GitHub は gh コマンドで PR を扱う。
export class GitHub implements appoutcome.GitHub {
  private readonly run: Run;

  constructor(run: Run = ghRun(timeout)) {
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
      throw new Error(`gh pr list の出力を読めません: ${errorText(e)}`, { cause: e });
    }
    const prs: outcome.PullRequest[] = [];
    for (const row of rows) {
      if (row.isCrossRepository) continue;
      try {
        prs.push(pullRequest(row));
      } catch (e) {
        throw new Error(`gh pr list の出力を読めません: PR #${row.number}: ${errorText(e)}`, { cause: e });
      }
    }
    return prs;
  }

  // 本体は remote.ts にある。
  remote(repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote> {
    return remoteImpl.remote(this.run, repoDir, signal);
  }
}

// ghRun は gh を実行して標準出力を返す関数を作る。失敗は、gh の理由を残して ConflictError で包む。
// gh は応答を受け取れないまま止まることがあるので、limit ミリ秒で打ち切って 1 回だけやり直す(gh は読むだけなので、流し直してよい)。
// 止まる前に gh が自分で接続をあきらめたとき(noResponse)も、同じくやり直す。やり直しても同じなら、gh の理由を残す。
// やり直しても時間切れなら、理由を「タイムアウト」にする。呼び出し元の signal の時間切れも同じ理由にし、やり直さない。
// 取り消し(時間切れでないもの)は包まずに signal.reason で投げる。
export function ghRun(limit: number): Run {
  return async (args, signal) => {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const ctx = withTimeout(signal, limit);
      try {
        const r = await proc.run("gh", args, { env: { GH_PROMPT_DISABLED: "1" }, signal: ctx });
        if (r.code === 0) return r.stdout;
        const reason = trimSpace(r.stderr);
        if (attempt < attempts && noResponse.test(reason)) {
          console.warn("gh が GitHub から応答を受け取れません", {
            command: args.slice(0, 2).join(" "),
            reason,
            attempt,
          });
          continue;
        }
        throw failed(reason === "" ? exitStatus(r.code) : reason);
      } catch (e) {
        if (e instanceof ConflictError) throw e;
        // 起動できなかった。標準エラーは無いので、起動の失敗の文を理由にする
        if (!ctx.aborted) throw failed(errorText(e), e);
        if (errorName(ctx.reason) !== "TimeoutError") throw e;
        if (signal?.aborted) break;
        console.warn("gh が時間内に終わりません", { command: args.slice(0, 2).join(" "), limit, attempt });
      }
    }
    throw failed("タイムアウトしました");
  };
}

function failed(reason: string, cause?: unknown): ConflictError {
  return new ConflictError(`GitHub と通信できませんでした: ${reason}`, { cause });
}

// PrRow は gh pr list --json の 1 件。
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

// CheckRow は statusCheckRollup の 1 件。CheckRun と StatusContext の項目が混ざる。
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

// 時刻のゼロ値(createdAt が無いときの値)。
const zeroTime = "0001-01-01T00:00:00Z";

// decodeRows は gh pr list の出力を、項目の型を確かめて読む。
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
  if (typeof v !== "number" || !Number.isSafeInteger(v))
    throw new Error(`cannot unmarshal into field ${key} of type int`);
  return v;
}

function list(o: Obj, key: string): unknown[] {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`cannot unmarshal into field ${key} of type []checkRow`);
  return v;
}

// RFC 3339 の時刻の形(秒の小数とタイムゾーンのずれを含む)。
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
      return "merged";
    case "CLOSED":
      return "closed";
    case "OPEN":
      return draft ? "draft" : "open";
    default:
      throw new Error(`知らない state ${quote(state)}`);
  }
}

export function reviewOf(decision: string): outcome.Review {
  switch (decision) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes_requested";
    case "REVIEW_REQUIRED":
      return "required";
    default:
      return "none";
  }
}

// check は statusCheckRollup の 1 件を domain の Check にする。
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
    throw new Error(`startedAt: ${errorText(e)}`, { cause: e });
  }
  return new outcome.Check({ name, result, startedAt: started });
}

function checkRunResult(status: string, conclusion: string): outcome.Result {
  if (status !== "COMPLETED") return "pending";
  switch (conclusion) {
    case "SUCCESS":
    case "NEUTRAL":
    case "SKIPPED":
      return "success";
    default:
      return "failure";
  }
}

function statusContextResult(state: string): outcome.Result {
  switch (state) {
    case "SUCCESS":
      return "success";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return "failure";
  }
}
