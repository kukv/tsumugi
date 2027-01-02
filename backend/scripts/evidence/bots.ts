// テンプレートに沿わない PR のうち、本文を見ずに通すもの(Renovate と、リリースが作る Scoop の PR)を見分ける。
import type { Change, PullRequest, Sources } from "./judge";
import { maskVersions } from "./settings";

const dependencyFiles = /^(?:(?:.*\/)?package\.json|bun\.lock|mise\.toml|\.github\/workflows\/[^/]+\.ya?ml)$/;

// trustedBot は、作者と変わったファイルが決まりどおりなら、その説明を返す。
export function trustedBot(pr: PullRequest, changes: readonly Change[], sources: Sources): string | undefined {
  if (pr.authorType !== "Bot" || changes.length === 0) {
    return undefined;
  }
  switch (pr.author) {
    case "renovate[bot]":
      return changes.every((change) => isVersionBump(change, sources)) ? "Renovate の依存の更新" : undefined;
    case "tsumugi-releaser[bot]":
      return changes.every((change) => change.path.startsWith("bucket/")) ? "Scoop の定義の更新" : undefined;
    default:
      return undefined;
  }
}

// bun.lock は依存の木が変わるので、中身は見ない
function isVersionBump(change: Change, sources: Sources): boolean {
  if (change.status !== "M" || !dependencyFiles.test(change.path)) {
    return false;
  }
  const before = sources.base(change.path);
  const after = sources.head(change.path);
  return (
    change.path === "bun.lock" ||
    (before !== undefined && after !== undefined && maskVersions(before) === maskVersions(after))
  );
}
