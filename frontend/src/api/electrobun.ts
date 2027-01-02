// Electrobun 版の Api。bun への要求(TsumugiRPC の bun.requests)を Api のメソッドに写す。
// electrobun/view には頼らず、main.tsx が作った request を受け取るので、偽の request でテストできる
import type { TsumugiRPC } from "../../../backend/src/rpc/schema";
import { type Api, apiErrorFrom } from "./client";

type Requests = TsumugiRPC["bun"]["requests"];
type Success<M extends keyof Requests> = Extract<Requests[M]["response"], { ok: true }>;

// bun へ 1 つ要求を送り、結果を待つ。params は引数を名前でまとめたもので、引数が無ければ undefined
export type Request = <M extends keyof Requests>(
  method: M,
  params: Requests[M]["params"],
) => Promise<Requests[M]["response"]>;

// 要求の上限。Electrobun の既定は 1 秒で、ブランチの取得や push、フォルダ選びが切れるので外す。
// bun の側(backend/src/rpc/schema.ts)と同じ値だが、画面は backend の値を読まないので、ここにも持つ
export const maxRequestTime = Infinity;

async function call<M extends keyof Requests>(
  request: Request,
  method: M,
  params: Requests[M]["params"],
): Promise<Success<M>["value"]> {
  let result: Requests[M]["response"];
  try {
    result = await request(method, params);
  } catch (e) {
    // 要求そのものの失敗(時間切れ、bun の受け手が投げた)。中の文は画面に出さない
    throw apiErrorFrom(undefined, e);
  }
  if (result.ok) return (result as Success<M>).value;
  throw apiErrorFrom(result.error, result);
}

export function createElectrobunApi(request: Request): Api {
  return {
    tree: () => call(request, "tree", undefined),
    currentWorks: () => call(request, "currentWorks", undefined),
    warnings: () => call(request, "warnings", undefined),
    repos: () => call(request, "repos", undefined),
    createWorkspace: (name) => call(request, "createWorkspace", { name }),
    createTask: (input) => call(request, "createTask", { input }),
    timeline: (agentId) => call(request, "timeline", { agentId }),
    commands: (agentId) => call(request, "commands", { agentId }),
    rewrite: (agentId, messageId, text) => call(request, "rewrite", { agentId, messageId, text }),
    models: (ai) => call(request, "models", { ai }),
    appliedModel: (agentId, choice) => call(request, "appliedModel", { agentId, choice }),
    setModel: (agentId, choice) => call(request, "setModel", { agentId, choice }),
    setSpawnModel: (taskId, choice) => call(request, "setSpawnModel", { taskId, choice }),
    addAttachment: (agentId, name, data) => call(request, "addAttachment", { agentId, name, data }),
    removeAttachment: (agentId, attachmentId) => call(request, "removeAttachment", { agentId, attachmentId }),
    attachmentData: (agentId, attachmentId) => call(request, "attachmentData", { agentId, attachmentId }),
    send: (agentId, text, attachments) => call(request, "send", { agentId, text, attachments }),
    interrupt: (agentId) => call(request, "interrupt", { agentId }),
    respondPermission: (agentId, requestId, allow) => call(request, "respondPermission", { agentId, requestId, allow }),
    answerQuestion: (agentId, requestId, answers) => call(request, "answerQuestion", { agentId, requestId, answers }),
    changes: (agentId, worktree) => call(request, "changes", { agentId, worktree }),
    pullRequest: (agentId, worktree) => call(request, "pullRequest", { agentId, worktree }),
    requestPullRequest: (agentId, worktree) => call(request, "requestPullRequest", { agentId, worktree }),
    renameTask: (taskId, title) => call(request, "renameTask", { taskId, title }),
    moveTask: (taskId, groupId) => call(request, "moveTask", { taskId, groupId }),
    checkClose: (taskId) => call(request, "checkClose", { taskId }),
    closeTask: (taskId) => call(request, "closeTask", { taskId }),
    discardTask: (taskId) => call(request, "discardTask", { taskId }),
    archiveTask: (taskId) => call(request, "archiveTask", { taskId }),
    restoreTask: (taskId) => call(request, "restoreTask", { taskId }),
    closeAgent: (agentId) => call(request, "closeAgent", { agentId }),
    reopenAgent: (agentId) => call(request, "reopenAgent", { agentId }),
    checkDeleteAgents: (agentIds) => call(request, "checkDeleteAgents", { agentIds }),
    deleteAgents: (agentIds, discard) => call(request, "deleteAgents", { agentIds, discard }),
    setViewing: (agentId) => call(request, "setViewing", { agentId }),
    closeWorkspace: (name, removeDir) => call(request, "closeWorkspace", { name, removeDir }),
    openPolicy: (name) => call(request, "openPolicy", { name }),
    policy: (name) => call(request, "policy", { name }),
    savePolicy: (name, text, base) => call(request, "savePolicy", { name, text, base }),
    setSpecReview: (name, on) => call(request, "setSpecReview", { name, on }),
    setSandbox: (name, on) => call(request, "setSandbox", { name, on }),
    renameWorkspace: (name, title) => call(request, "renameWorkspace", { name, title }),
    createGroup: (name, title) => call(request, "createGroup", { name, title }),
    renameGroup: (name, groupId, title) => call(request, "renameGroup", { name, groupId, title }),
    removeGroup: (name, groupId) => call(request, "removeGroup", { name, groupId }),
    settings: () => call(request, "settings", undefined),
    saveLocations: (input) => call(request, "saveLocations", { input }),
    saveAISettings: (input) => call(request, "saveAISettings", { input }),
    saveKeepClosed: (count) => call(request, "saveKeepClosed", { count }),
    setRemote: (on) => call(request, "setRemote", { on }),
    remoteStatus: () => call(request, "remoteStatus", undefined),
    issueRemoteCode: () => call(request, "issueRemoteCode", undefined),
    connectRemote: (address, code) => call(request, "connectRemote", { address, code }),
    approveRemote: (id) => call(request, "approveRemote", { id }),
    rejectRemote: (id) => call(request, "rejectRemote", { id }),
    revokeRemote: (id) => call(request, "revokeRemote", { id }),
    changeRemoteAddress: (id, address) => call(request, "changeRemoteAddress", { id, address }),
    renewRemoteKey: () => call(request, "renewRemoteKey", undefined),
    remoteTasks: (peerId) => call(request, "remoteTasks", { peerId }),
    remoteTimeline: (peerId, agentId) => call(request, "remoteTimeline", { peerId, agentId }),
    sendRemote: (peerId, agentId, text, sendId) => call(request, "sendRemote", { peerId, agentId, text, sendId }),
    setRemoteSend: (id, allow) => call(request, "setRemoteSend", { id, allow }),
    checkLocation: (path) => call(request, "checkLocation", { path }),
    suggestedRepoRoot: () => call(request, "suggestedRepoRoot", undefined),
    pickFolder: () => call(request, "pickFolder", undefined),
    openUrl: (url) => call(request, "openUrl", { url }),
    copyText: (text) => call(request, "copyText", { text }),
    saveSvg: (text) => call(request, "saveSvg", { text }),
    planUsage: () => call(request, "planUsage", undefined),
    activities: (agentId) => call(request, "activities", { agentId }),
    contextUsage: (agentId) => call(request, "contextUsage", { agentId }),
  };
}
