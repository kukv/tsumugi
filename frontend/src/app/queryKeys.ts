import { localMachine } from "./machines";

// 手元以外の PC のキーの先頭。その PC の分をまとめて無効にするときにも使う
export const machineKey = (machine: string) => ["machine", machine];

// PC ごとのクエリと更新のキー。取得も無効化も、ここのキーだけを使う(部品では useApp の keys)。
// 形は [名前, ID] の順で、手元以外の PC の分は、前に machineKey を付ける。
// バックエンドの変化で古くなるキーを足したら、useAgentEvents.ts にも足す
export function queryKeysFor(machine: string) {
  const key = (...parts: string[]) => (machine === localMachine ? parts : [...machineKey(machine), ...parts]);
  return {
    tree: key("tree"),
    settings: key("settings"),
    repos: key("repos"),
    warnings: key("warnings"),
    models: key("models"),
    planUsage: key("plan-usage"),
    suggestedRepoRoot: key("suggested-repo-root"),
    location: (path: string) => key("location", path),
    policy: (workspace: string) => key("policy", workspace),
    // 全部のタスクの分
    closeChecks: key("close-check"),
    closeCheck: (taskId: string) => key("close-check", taskId),
    timeline: (agentId: string) => key("timeline", agentId),
    commands: (agentId: string) => key("commands", agentId),
    attachment: (attachmentId: string) => key("attachment", attachmentId),
    contextUsage: (agentId: string) => key("context-usage", agentId),
    // 選択で中身が変わるので、選択もキーに入れる
    appliedModel: (agentId: string, model: string, effort: string) => key("applied-model", agentId, model, effort),
    changes: (agentId: string, worktree: string) => key("changes", agentId, worktree),
    pullRequest: (agentId: string, worktree: string) => key("pull-request", agentId, worktree),
    // そのエージェントの分をまとめて無効にするときのキー(どの選択でも、どの worktree でも)
    appliedModelsOf: (agentId: string) => key("applied-model", agentId),
    changesOf: (agentId: string) => key("changes", agentId),
    pullRequestsOf: (agentId: string) => key("pull-request", agentId),
    // 更新(mutation)のキー
    send: (agentId: string) => key("send", agentId),
    requestPullRequest: (agentId: string, worktree: string) => key("request-pull-request", agentId, worktree),
    requestPullRequestsOf: (agentId: string) => key("request-pull-request", agentId),
  };
}

export type QueryKeys = ReturnType<typeof queryKeysFor>;

// 手元の PC の bun が持つ、リモート接続のクエリのキー
export const remoteKeys = {
  machines: ["machines"],
  settings: ["remote-settings"],
};
