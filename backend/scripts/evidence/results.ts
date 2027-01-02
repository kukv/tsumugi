// テストの生の結果(bun の junit と Vitest の json)を読み、修正の証拠とテストの安定を判定する。
import { z } from "zod";

export interface Result {
  readonly path: string;
  readonly name: string;
  readonly status: "pass" | "fail" | "skip";
  // 失敗の種類と文。fail のときだけ
  readonly error: string;
}

// 1 つの OS の結果。流れなかった回は undefined
export interface OsResults {
  readonly os: string;
  // PR のコードで続けて流した結果
  readonly after: readonly (readonly Result[] | undefined)[];
  // テスト以外を修正前に戻して流した結果
  readonly before: readonly Result[] | undefined;
}

// 無い API を呼んだだけでも落ちる種類。修正前の動作の証拠には数えない
const notEvidence =
  /^(?:TypeError|ReferenceError|SyntaxError|ResolveMessage|BuildMessage)\b|Cannot find module|Element type is invalid/;

// readJunit は bun test の junit を読む。属性の中の < と > は bun が逃がすので、タグは正規表現で切り出せる。
export function readJunit(xml: string): Result[] {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(
    ([, attributes = "", inner = ""]) => {
      const attribute = (source: string, name: string): string =>
        unescapeXml(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(source)?.[1] ?? "");
      const failure = /<(?:failure|error)\b([^>]*)>/.exec(inner)?.[1];
      return {
        path: `backend/${attribute(attributes, "file").replaceAll("\\", "/").replace(/^\.\//, "")}`,
        name: [attribute(attributes, "classname"), attribute(attributes, "name")]
          .filter((part) => part !== "")
          .join(" > "),
        status: failure !== undefined ? "fail" : /<skipped\b/.test(inner) ? "skip" : "pass",
        error: failure === undefined ? "" : `${attribute(failure, "type")}: ${attribute(failure, "message")}`,
      };
    },
  );
}

function unescapeXml(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

const vitestReport = z.object({
  testResults: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      message: z.string().optional(),
      assertionResults: z.array(
        z.object({ fullName: z.string(), status: z.string(), failureMessages: z.array(z.string()).nullish() }),
      ),
    }),
  ),
});

export function readVitest(json: string): Result[] {
  return vitestReport.parse(JSON.parse(json)).testResults.flatMap((file): Result[] => {
    const full = file.name.replaceAll("\\", "/");
    const path = full.slice(full.lastIndexOf("/frontend/src/") + 1);
    if (file.assertionResults.length === 0 && file.status === "failed") {
      return [{ path, name: "(読み込み)", status: "fail", error: `SyntaxError: ${file.message ?? ""}` }];
    }
    return file.assertionResults.map((test) => ({
      path,
      name: test.fullName,
      status: test.status === "passed" ? "pass" : test.status === "failed" ? "fail" : "skip",
      error: test.status === "failed" ? (test.failureMessages?.[0] ?? "") : "",
    }));
  });
}

// unstable は、続けて流したうち 1 回でも落ちたか、流れなかったものを返す。
export function unstable(results: OsResults, files: readonly string[]): string[] {
  return results.after.flatMap((run, i) => {
    const at = `${results.os} の ${i + 1} 回目`;
    if (run === undefined) {
      return [`${at}: テストの結果が残らなかった(途中で止まったか、時間切れ)`];
    }
    const failed = run
      .filter((result) => files.includes(result.path) && result.status === "fail")
      .map((result) => `${at}: ${result.path} の「${result.name}」が落ちた(${firstLine(result.error)})`);
    const missing = files
      .filter((file) => !run.some((result) => result.path === file))
      .map((file) => `${at}: ${file} のテストが 1 件も流れなかった`);
    return [...failed, ...missing];
  });
}

export interface Proof {
  readonly evidence: readonly string[];
  // 落ちたが、証拠に数えなかったもの
  readonly rejected: readonly string[];
}

// proofOf は、PR では毎回通り、修正前のコードでは落ちるテストを集める。
export function proofOf(results: OsResults, files: readonly string[]): Proof {
  const passesNow = (failed: Result): boolean =>
    results.after.length > 0 &&
    results.after.every((run) => {
      const same = run?.filter((result) => result.path === failed.path && result.name === failed.name) ?? [];
      return same.length > 0 && same.every((result) => result.status === "pass");
    });
  const evidence: string[] = [];
  const rejected: string[] = [];
  for (const failed of (results.before ?? []).filter((r) => r.status === "fail" && files.includes(r.path))) {
    const line = `${results.os}: ${failed.path} の「${failed.name}」(${firstLine(failed.error)})`;
    if (!notEvidence.test(failed.error) && passesNow(failed)) {
      evidence.push(line);
    } else {
      rejected.push(line);
    }
  }
  return { evidence, rejected };
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").slice(0, 200);
}
