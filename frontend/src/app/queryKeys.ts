import type { AI, ChoiceView } from "../api/client";

// クエリのキー。取得も無効化も、ここのキーだけを使う。形は [名前, ID] の順。
// バックエンドの変化で古くなるキーを足したら、useAgentEvents.ts にも足す
export const queryKeys = {
  tree: ["tree"],
  settings: ["settings"],
  remote: ["remote"],
  repos: ["repos"],
  warnings: ["warnings"],
  models: (ai: AI) => ["models", ai],
  planUsage: ["plan-usage"],
  suggestedRepoRoot: ["suggested-repo-root"],
  location: (path: string) => ["location", path],
  policy: (workspace: string) => ["policy", workspace],
  // 全部の相手の分
  allRemoteTasks: ["remote-tasks"],
  remoteTasks: (peerId: string) => ["remote-tasks", peerId],
  // 全部のタスクの分
  closeChecks: ["close-check"],
  closeCheck: (taskId: string) => ["close-check", taskId],
  timeline: (agentId: string) => ["timeline", agentId],
  commands: (agentId: string) => ["commands", agentId],
  attachment: (attachmentId: string) => ["attachment", attachmentId],
  activities: (agentId: string) => ["activities", agentId],
  contextUsage: (agentId: string) => ["context-usage", agentId],
  // 選択で中身が変わるので、選択もキーに入れる
  appliedModel: (agentId: string, { ai, model, effort }: ChoiceView) => ["applied-model", agentId, ai, model, effort],
  changes: (agentId: string, worktree: string) => ["changes", agentId, worktree],
  pullRequest: (agentId: string, worktree: string) => ["pull-request", agentId, worktree],
  // そのエージェントの分をまとめて無効にするときのキー(どの選択でも、どの worktree でも)
  appliedModelsOf: (agentId: string) => ["applied-model", agentId],
  changesOf: (agentId: string) => ["changes", agentId],
  pullRequestsOf: (agentId: string) => ["pull-request", agentId],
};
