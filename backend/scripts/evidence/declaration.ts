// PR の申告(ラベルと見出し)が、evidence の事実と合うかを見る。申告がもっともかは見ない。
import type { Row } from "./checks";
import type { Finding } from "./format";
import type { Report } from "./judge";
import { type Heading, headings, readSections } from "./sections";

const fix = "Kind: Bug Fix";

// 名前の意味は docs/autonomous-dev.md
export const kinds = [
  fix,
  "Kind: Feature",
  "Kind: Enhancement",
  "Kind: Refactoring",
  "Kind: Tests",
  "Kind: Documentation",
  "Kind: Dependencies",
  "Kind: CI",
] as const;

export const noFailingTest = "Allow: No failing test";
export const testRemoval = "Allow: Test removal";
export const approved = "Decision: Approved";
export const notNeeded = "Decision: Not needed";

export interface Declaration {
  readonly number: number;
  readonly body: string | null;
  readonly user: { readonly type: string };
  readonly labels: readonly { readonly name: string }[];
}

// declarationRows の report は、evidence が通るまで undefined
export function declarationRows(pull: Declaration, report: Report | undefined): Row[] {
  if (report?.facts.bot !== undefined) {
    return [
      {
        name: "ラベルと見出し",
        state: "success",
        detail: "決まった bot の PR なので見ない",
        findings: [{ message: report.facts.bot }],
      },
    ];
  }
  // ラベルも見出しも求めない bot かは、evidence の事実で決まる
  if (report === undefined && pull.user.type === "Bot") {
    return [{ name: "ラベルと見出し", state: "waiting", detail: "evidence の事実を待つ" }];
  }
  const has = (...names: readonly string[]): boolean => pull.labels.some(({ name }) => names.includes(name));
  return [kindRow(pull, has), headingRow(pull, has), ...exceptionRows(pull, has, report)];
}

type Has = (...names: readonly string[]) => boolean;

function addLabel(pull: Declaration, name: string): string {
  return `\`gh pr edit ${pull.number} --add-label "${name}"\``;
}

function kindRow(pull: Declaration, has: Has): Row {
  const found = kinds.filter((kind) => has(kind));
  return found.length > 0
    ? { name: "種類のラベル", state: "success", detail: found.join("、") }
    : {
        name: "種類のラベル",
        state: "failure",
        detail: "`Kind:` のラベルが無い",
        next:
          `当てはまるものを付ける(2 つ以上でもよい): ${kinds.map((kind) => `\`${kind}\``).join("、")}。` +
          `例: ${addLabel(pull, "Kind: Feature")}。付けると自動で流れ直す。`,
      };
}

function headingRow(pull: Declaration, has: Has): Row {
  const content = readSections(pull.body ?? "");
  const problems = (Object.keys(headings) as Heading[]).flatMap((heading) => {
    const found = content(heading);
    switch (found) {
      case "missing":
        return [`「## ${heading}」の見出しが無い`];
      case "empty":
        return [`「${heading}」の中身が空`];
      case "none":
        return headings[heading] === "required"
          ? [`「${heading}」が「なし」になっている`]
          : heading === "設計" && has(approved, notNeeded)
            ? ["`Decision:` のラベルが付いているのに、「設計」が「なし」になっている"]
            : [];
      case "written":
        return [];
      default:
        found satisfies never;
        return [];
    }
  });
  return problems.length === 0
    ? { name: "本文の見出し", state: "success", detail: "そろっている" }
    : {
        name: "本文の見出し",
        state: "failure",
        detail: problems.join("。"),
        next:
          "本文を `.github/pull_request_template.md` の見出しに合わせて書く。書くことが無いとき「なし」でよいのは、" +
          `${(Object.keys(headings) as Heading[])
            .filter((heading) => headings[heading] === "optional")
            .map((heading) => `「${heading}」`)
            .join("")}だけ。直すと自動で流れ直す。`,
      };
}

function exceptionRows(pull: Declaration, has: Has, report: Report | undefined): Row[] {
  if (report === undefined) {
    return [{ name: "事実とラベルの照らし合わせ", state: "waiting", detail: "evidence の事実を待つ" }];
  }
  const { facts, proof } = report;
  const rows: Row[] = [];

  if (has(fix)) {
    rows.push(
      proof.evidence.length > 0
        ? {
            name: "修正の証拠",
            state: "success",
            detail: "修正前のコードで落ちるテストがある",
            findings: some(proof.evidence.map((message) => ({ message }))),
          }
        : exception({
            name: "修正の証拠",
            allowed: has(noFailingTest) ? noFailingTest : undefined,
            detail: "修正前のコードで落ちるテストが無い",
            next:
              "次のどちらかにする。(1) 修正前のコードで、確かめの失敗(expect など)で落ちるテストを足す。" +
              "(2) 落とせるテストを書けないなら、本文の「確認したこと」に理由と代わりの確かめ方を書き、" +
              `${addLabel(pull, noFailingTest)} でラベルを付ける。`,
            findings: [{ message: proof.reason }],
          }),
    );
  }

  const loosened = facts.tests.filter((change) => change.loosened);
  if (loosened.length > 0) {
    rows.push(
      exception({
        name: "消えたテスト",
        allowed: has(testRemoval) ? testRemoval : undefined,
        detail: `消えたか緩んだテストが ${loosened.length} 件ある`,
        next:
          "意図しないものなら、テストを戻す。意図したものなら、本文の「確認したこと」に理由を書き、" +
          `${addLabel(pull, testRemoval)} でラベルを付ける。`,
        findings: some(loosened.map(({ message, path, line }) => ({ message, path, line }))),
      }),
    );
  }

  const decision = [approved, notNeeded].filter((name) => has(name)).join("、");
  if (facts.areas.length > 0) {
    rows.push(
      exception({
        name: "人に聞く場所",
        allowed: decision === "" ? undefined : decision,
        detail: `${facts.areas.map(({ area }) => area).join("、")}のファイルが変わった`,
        next:
          "人と決めた変更なら、本文の「設計」に決めた場所(設計書か、会話の日付と中身)を書き、" +
          `${addLabel(pull, approved)} でラベルを付ける。形式や守りや検査が変わらないか、検査を足すだけなら、` +
          `「設計」に理由を書き、${addLabel(pull, notNeeded)} で付ける。どちらでもなければ、作業中の会話で人に聞く。`,
        findings: facts.areas.map(({ area, paths }) => ({
          message: `${area}: ${paths.slice(0, 5).join("、")}${paths.length > 5 ? ` ほか ${paths.length - 5} 件` : ""}`,
        })),
      }),
    );
  }

  const unused = [
    ...(has(noFailingTest) && (!has(fix) || proof.evidence.length > 0) ? [noFailingTest] : []),
    ...(has(testRemoval) && loosened.length === 0 ? [testRemoval] : []),
    ...(decision !== "" && facts.areas.length === 0 ? [decision] : []),
  ];
  if (unused.length > 0) {
    rows.push({ name: "使っていない例外のラベル", state: "success", detail: `${unused.join("、")}(外してよい)` });
  }
  return rows;
}

function exception(row: {
  name: string;
  allowed: string | undefined;
  detail: string;
  next: string;
  findings: readonly Finding[];
}): Row {
  const { name, allowed, detail, next, findings } = row;
  return allowed === undefined
    ? { name, state: "failure", detail, next, findings }
    : { name, state: "success", detail: `${detail}。\`${allowed}\` で通した`, findings };
}

function some(findings: readonly Finding[]): readonly Finding[] {
  return findings.length > 10 ? [...findings.slice(0, 10), { message: `ほか ${findings.length - 10} 件` }] : findings;
}
