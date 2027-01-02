// PR 1 件の判定を組み立てる。git や GitHub に触れないので、見本を渡して確かめられる。
import { z } from "zod";
import { type Body, labels, readBody } from "./body";
import { trustedBot } from "./bots";
import { type Area, areaOf, isScenario, isUnitTest } from "./paths";
import { type OsResults, proofOf, unstable } from "./results";
import { changesChecks } from "./settings";
import { compareTests, hasTests, type TestChange } from "./tests";

export interface PullRequest {
  readonly body: string;
  readonly author: string;
  readonly authorType: string;
  readonly fromFork: boolean;
}

export interface Change {
  readonly path: string;
  readonly status: "A" | "M" | "D";
}

// PR の前(base)と後(head)のファイルの中身。無ければ undefined
export interface Sources {
  readonly base: (path: string) => string | undefined;
  readonly head: (path: string) => string | undefined;
}

const finding = z.object({
  message: z.string(),
  path: z.string().optional(),
  line: z.number().optional(),
});

export type Finding = z.infer<typeof finding>;

// plan の job が決め、ほかの job に渡すもの
export const planSchema = z.object({
  failures: z.array(finding),
  // 落とさないが、あとから追えるように出すもの
  notes: z.array(finding),
  // 両方の OS で流す、足したか変えた単体のテスト
  files: z.array(z.string()),
  // 修正前のコードでも流すか。required は証拠が無ければ落とし、recorded は結果を記録するだけにする
  proof: z.enum(["none", "required", "recorded"]),
});

export type Plan = z.infer<typeof planSchema>;

export function makePlan(pr: PullRequest, changes: readonly Change[], sources: Sources): Plan {
  const nothing: Plan = { failures: [], notes: [], files: [], proof: "none" };
  if (pr.fromFork) {
    return {
      ...nothing,
      failures: [{ message: "フォークからの PR は判定しない。このリポジトリのブランチから PR を作り直す。" }],
    };
  }
  const bot = trustedBot(pr, changes, sources);
  if (bot !== undefined) {
    return { ...nothing, notes: [{ message: `${bot}なので、本文は見ない。` }] };
  }

  const body = readBody(pr.body);
  const files = changes
    .filter(({ path, status }) => status !== "D" && isUnitTest(path) && hasTests(path, sources.head(path) ?? ""))
    .map(({ path }) => path);
  const fix = body.kinds.length === 1 && body.kinds[0] === "修正";
  const explained = body.noFailingTest !== undefined && body.alternative !== undefined;

  const failures: Finding[] = [];
  const notes: Finding[] = [];
  if (body.kinds.length !== 1) {
    failures.push({
      message:
        "「## 種類」に、修正・機能・作り直し・そのほか のうち 1 つだけを書く。" +
        `いまは ${body.kinds.length === 0 ? "どれも無い" : body.kinds.join("、")}。`,
    });
  }
  if (fix && explained) {
    notes.push({
      message: `修正の証拠は理由で通した。${labels.noFailingTest}: ${body.noFailingTest} / ${labels.alternative}: ${body.alternative}`,
    });
  } else if (fix && files.length === 0) {
    failures.push({ message: `修正の PR なのに、足したか変えた単体のテストが無い。${howToProve}` });
  }
  addRemovals(compareTests(...testSources(changes, sources)), body, failures, notes);
  addAreas(changes, body, sources, failures, notes);
  return { failures, notes, files, proof: !fix || files.length === 0 ? "none" : explained ? "recorded" : "required" };
}

const howToProve =
  "次のどちらかにする。(1) 修正前のコードで、確かめの失敗(expect など)で落ちるテストを足す。" +
  `(2) 落とせるテストを書けないなら、PR の「確認したこと」に「- ${labels.noFailingTest}: …」と「- ${labels.alternative}: …」の 2 行を書く。`;

function testSources(changes: readonly Change[], sources: Sources): [Map<string, string>, Map<string, string>] {
  const tests = changes.filter(({ path }) => isUnitTest(path) || isScenario(path));
  const collect = (read: (path: string) => string | undefined): Map<string, string> =>
    new Map(
      tests.flatMap(({ path }): [string, string][] => {
        const source = read(path);
        return source === undefined ? [] : [[path, source]];
      }),
    );
  return [collect(sources.base), collect(sources.head)];
}

function addRemovals(changed: readonly TestChange[], body: Body, failures: Finding[], notes: Finding[]): void {
  const loosened = changed.filter((change) => change.loosened);
  if (loosened.length > 0 && body.removal === undefined) {
    failures.push({
      message:
        `消えたか緩んだテストが ${loosened.length} 件ある(下の一覧)。意図したものなら、PR の「確認したこと」に` +
        `「- ${labels.removal}: …」を書く。意図しないものなら、テストを戻す。`,
    });
  } else if (loosened.length > 0) {
    notes.push({ message: `${labels.removal}: ${body.removal}` });
  }
  // GitHub が差分に出す注記は 1 手順に 10 件までなので、緩んだものを先にする
  notes.push(
    ...[...loosened, ...changed.filter((change) => !change.loosened)].map(({ message, path, line }) => ({
      message,
      path,
      line,
    })),
  );
}

function addAreas(
  changes: readonly Change[],
  body: Body,
  sources: Sources,
  failures: Finding[],
  notes: Finding[],
): void {
  const touched = new Map<Area, string[]>();
  for (const change of changes) {
    const { path } = change;
    const checks = changesChecks(change, sources);
    const area = checks === undefined ? areaOf(path) : checks ? "判定の仕組み" : undefined;
    if (area !== undefined) {
      touched.set(area, [...(touched.get(area) ?? []), path]);
    }
  }
  const problems = body.decisions.map((decision) => decisionProblem(decision, sources));
  if (touched.size > 0) {
    notes.push(...body.decisions.map((decision) => ({ message: `${labels.decision}: ${decision}` })));
    failures.push(...problems.flatMap((problem) => (problem === undefined ? [] : [{ message: problem }])));
  }
  const decided = problems.includes(undefined);
  for (const [area, paths] of touched) {
    const label = area === "判定の仕組み" ? labels.notLoosening : labels.notAsking;
    const reason = area === "判定の仕組み" ? body.notLoosening : body.notAsking;
    const where = `${area}のファイルが変わった(${paths.slice(0, 5).join("、")}${paths.length > 5 ? ` ほか ${paths.length - 5} 件` : ""})`;
    if (reason !== undefined) {
      notes.push({ message: `${where}。${label}: ${reason}` });
    } else if (!decided) {
      const same = area === "判定の仕組み" ? "テストや検査を足すだけで緩めていない" : "形式や守りが変わらない";
      failures.push({
        message:
          `${where}。人と決めた変更なら、PR の「設計」に「- ${labels.decision}: <設計書のパス>」か` +
          `「- ${labels.decision}: 会話 YYYY-MM-DD <決まった中身>」を書く。${same}なら「- ${label}: …」を書く。` +
          "どちらでもなければ、作業中の会話で人に聞いてから書く。",
      });
    }
  }
}

// decisionProblem は、「決めたこと」の行が指すものを確かめる。正しければ undefined
function decisionProblem(decision: string, sources: Sources): string | undefined {
  const path = /\bdocs\/[^\s`()<>「」、。]+\.md\b/.exec(decision)?.[0];
  if (path !== undefined) {
    const text = sources.head(path);
    if (text === undefined) {
      return `「${labels.decision}」に書いた ${path} が無い。正しいパスに直す。`;
    }
    return /決めたこと|利用者の(?:承認|決定|判断)/.test(text)
      ? undefined
      : `${path} に、人が決めたことの記録が無い。「決めたこと」の節に日付と中身を書く。`;
  }
  const talk = /^会話\s*(\d{4}-\d{2}-\d{2})\s*(.*)$/.exec(decision);
  const date = new Date(`${talk?.[1] ?? ""}T00:00:00Z`);
  const real = !Number.isNaN(date.getTime()) && date.toISOString().startsWith(talk?.[1] ?? "-");
  return real && /[\p{L}\p{N}]/u.test(talk?.[2] ?? "")
    ? undefined
    : `「- ${labels.decision}: …」は、docs/ の設計書のパスか「会話 YYYY-MM-DD <決まった中身>」の形で書く。`;
}

// judgeResults は、2 つの OS で流した結果から、安定と修正の証拠を判定する。
export function judgeResults(plan: Plan, results: readonly OsResults[]): { failures: Finding[]; notes: Finding[] } {
  const failures: Finding[] = results
    .flatMap((os) => unstable(os, plan.files))
    .map((message) => ({ message: `${message}。3 回続けて通るように直す。再試行で隠さない。` }));
  if (plan.proof === "none") {
    return { failures, notes: [] };
  }
  const proofs = results.map((os) => proofOf(os, plan.files));
  const evidence = proofs.flatMap((proof) => proof.evidence);
  const rejected = proofs.flatMap((proof) => proof.rejected);
  const absent = proofs.flatMap((proof) => proof.absent);
  if (evidence.length === 0) {
    const why = whyNoEvidence(rejected, absent);
    return plan.proof === "recorded"
      ? { failures, notes: [{ message: `修正前のコードでも流した結果: ${why}` }] }
      : { failures: [...failures, { message: `修正の証拠が無い。${why}${howToProve}` }], notes: [] };
  }
  const more = evidence.length > 5 ? ` ほか ${evidence.length - 5} 件` : "";
  return {
    failures,
    notes: [{ message: `修正の証拠。修正前のコードで落ちた: ${evidence.slice(0, 5).join(" / ")}${more}` }],
  };
}

function whyNoEvidence(rejected: readonly string[], absent: readonly string[]): string {
  const reasons = [
    absent.length === 0
      ? ""
      : `修正前のコードで 1 件も流れなかったファイルがある(${absent.join("、")})。読み込みの失敗などで、証拠に数えない。`,
    rejected.length === 0
      ? ""
      : `修正前のコードで落ちたテストはあるが、証拠に数えない(${rejected.slice(0, 5).join(" / ")})。` +
        "読み込みの失敗、TypeError・ReferenceError・SyntaxError、ファイルが無いエラーは、無い API や見本を使っただけでも出るため。" +
        "製品がそれを投げる不具合なら、投げないことや結果を expect で確かめるか、(2) の 2 行を書く。",
  ].join("");
  return reasons === "" ? "変わったテストは、修正前のコードでもすべて通った。" : reasons;
}
