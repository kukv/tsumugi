// ほかの PC に許す操作。
// 並べたものだけを通す。契約に操作を足しても、ここに足すまで届かない。

// repeat は読むだけか、接続ごとの状態を置くだけの操作。もう一度流しても害が無いので、覚えた結果を返さず毎回流す。
// once は状態を変える操作。同じ要求を二度実行しない。
export type Access = "repeat" | "once";

const operations: ReadonlyMap<string, Access> = new Map([
  ["tree", "repeat"],
  ["warnings", "repeat"],
  ["repos", "repeat"],
  ["timeline", "repeat"],
  ["commands", "repeat"],
  ["models", "repeat"],
  ["appliedModel", "repeat"],
  ["attachmentData", "repeat"],
  ["changes", "repeat"],
  ["pullRequest", "repeat"],
  ["checkClose", "repeat"],
  ["setViewing", "repeat"],
  ["policy", "repeat"],
  ["settings", "repeat"],
  ["checkLocation", "repeat"],
  ["suggestedRepoRoot", "repeat"],
  ["planUsage", "repeat"],
  ["contextUsage", "repeat"],
  ["createWorkspace", "once"],
  ["createTask", "once"],
  ["rewrite", "once"],
  ["setModel", "once"],
  ["addAttachment", "once"],
  ["removeAttachment", "once"],
  ["send", "once"],
  ["interrupt", "once"],
  ["respondPermission", "once"],
  ["answerQuestion", "once"],
  ["requestPullRequest", "once"],
  ["renameTask", "once"],
  ["closeTask", "once"],
  ["discardTask", "once"],
  ["archiveTask", "once"],
  ["restoreTask", "once"],
  ["closeAgent", "once"],
  ["reopenAgent", "once"],
  ["closeWorkspace", "once"],
  ["savePolicy", "once"],
  ["setSpecReview", "once"],
  ["renameWorkspace", "once"],
  ["saveLocations", "once"],
]);

// accessOf は操作の扱い。許していなければ undefined。
// サンドボックスの切り替え(setSandbox)は、オンにする向きも含めてその PC の画面でしかできない。
export function accessOf(method: string): Access | undefined {
  return operations.get(method);
}

// 相手から受けるメッセージ。窓の状態や、相手の通知が押されたことは、その PC だけのものなので受けない。
const pushes: ReadonlySet<string> = new Set([
  "agentEvent",
  "agentStatus",
  "taskChanged",
  "notice",
  "withdraw",
  "badge",
]);

export function isPushAllowed(name: string): boolean {
  return pushes.has(name);
}
