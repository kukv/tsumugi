// PR のコードから分かる事実を集める。git や GitHub に触れないので、見本を渡して確かめられる。
// 申告(ラベルと本文)は読まない。事実と申告を照らすのは declaration.ts。
import { z } from "zod";
import { trustedBot } from "./bots";
import { type Area, areaOf, areaNames, isScenario, isUnitTest } from "./paths";
import { type OsResults, proofOf, unstable } from "./results";
import { changesChecks } from "./settings";
import { compareTests, hasTests } from "./tests";

export interface PullRequest {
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

// plan の job が決め、ほかの job に渡すもの
export const factsSchema = z.strictObject({
  fork: z.boolean(),
  // 申告を求めない bot の PR なら、その説明
  bot: z.string().optional(),
  // 両方の OS で流す、足したか変えた単体のテスト
  files: z.array(z.string()),
  // 消えたか変わったテスト。loosened は、消えたか緩んだもの
  tests: z.array(
    z.strictObject({
      message: z.string(),
      path: z.string(),
      line: z.int().positive().optional(),
      loosened: z.boolean(),
    }),
  ),
  // 人に聞く場所のうち、変わったファイル
  areas: z.array(z.strictObject({ area: z.enum(areaNames), paths: z.array(z.string()).min(1) })),
});

export type Facts = z.infer<typeof factsSchema>;

// evidence の job が成果物に残し、merge-ready が読むもの。どの実行のどの回の、どのコミットの事実かを入れる
export const reportSchema = z.strictObject({
  runId: z.int(),
  attempt: z.int(),
  head: z.string(),
  facts: factsSchema,
  proof: z.strictObject({
    // 修正前のコードで落ちたテスト
    evidence: z.array(z.string()),
    // evidence が空のときの、証拠が無い理由
    reason: z.string(),
  }),
});

export type Report = z.infer<typeof reportSchema>;

export function makeFacts(pr: PullRequest, changes: readonly Change[], sources: Sources): Facts {
  const nothing: Facts = { fork: pr.fromFork, files: [], tests: [], areas: [] };
  if (pr.fromFork) {
    return nothing;
  }
  const bot = trustedBot(pr, changes, sources);
  if (bot !== undefined) {
    return { ...nothing, bot };
  }
  return {
    fork: false,
    files: changes
      .filter(({ path, status }) => status !== "D" && isUnitTest(path) && hasTests(path, sources.head(path) ?? ""))
      .map(({ path }) => path),
    tests: compareTests(...testSources(changes, sources)).map(({ message, path, line, loosened }) => ({
      message,
      path,
      line,
      loosened,
    })),
    areas: touchedAreas(changes, sources),
  };
}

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

function touchedAreas(changes: readonly Change[], sources: Sources): Facts["areas"] {
  const touched = new Map<Area, string[]>();
  for (const change of changes) {
    const checks = changesChecks(change, sources);
    const area = checks === undefined ? areaOf(change.path) : checks ? "判定の仕組み" : undefined;
    if (area !== undefined) {
      touched.set(area, [...(touched.get(area) ?? []), change.path]);
    }
  }
  return [...touched].map(([area, paths]) => ({ area, paths }));
}

// judgeResults は、2 つの OS で流した結果から、テストの安定を判定し、修正の証拠を集める。
// 修正前の回はどの PR でも流すので、その回の失敗は不合格にしない。修正の PR に証拠が要るかは merge-ready が見る。
export function judgeResults(
  files: readonly string[],
  results: readonly OsResults[],
): { failures: string[]; proof: Report["proof"] } {
  const failures = results
    .flatMap((os) => unstable(os, files))
    .map((message) => `${message}。3 回続けて通るように直す。再試行で隠さない。`);
  const proofs = results.map((os) => proofOf(os, files));
  const evidence = proofs.flatMap((proof) => proof.evidence);
  return {
    failures,
    proof: {
      evidence,
      reason:
        evidence.length > 0
          ? ""
          : whyNoEvidence(
              proofs.flatMap((proof) => proof.rejected),
              proofs.flatMap((proof) => proof.absent),
            ),
    },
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
        "製品がそれを投げる不具合なら、投げないことや結果を expect で確かめる。",
  ].join("");
  return reasons === "" ? "変わったテストは、修正前のコードでもすべて通った。" : reasons;
}
