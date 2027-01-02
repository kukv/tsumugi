// Electrobun の bun の側の要求の受け手。
// 受け手はどれも Service のメソッドを 1 つ呼び、結果の型(Result)で返す。
// Electrobun は投げた例外の message しか運ばず、Error でない値が投げられると画面は時間切れまで待つので、受け手は投げない。
import { errorText } from "../domain/errors";
import type { ApiErrorBody, Result, TsumugiRPC } from "../rpc/schema";
import type { Service } from "./service";

// internalError は変換そのものが失敗したときに返す形(errors.ts の予期しないエラーと同じ文)。
const internalError: ApiErrorBody = { code: "internal", message: "予期しないエラーが起きました" };

// closingError は終わり始めたあとの要求に返す形。
const closingError: ApiErrorBody = { code: "conflict", message: "アプリを終了しています" };

type Requests = TsumugiRPC["bun"]["requests"];

// Handlers は要求ごとの受け手。要求の名前から作るので、受け手の抜けも余りも型の誤りになる。
export type Handlers = {
  [K in keyof Requests]: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
};

// handlers は service のメソッドを要求の受け手にする。marshal は投げられたものを画面に返す形にする(errors.ts の errorMarshaler)。
// closing は終わり始めたか(shutdown.ts の started)。終わり始めたら、サービスを呼ばずに conflict で断る
// (stopAll のあとに届いた send などで claude を起動し直さないため)。
export function handlers(
  service: Service,
  marshal: (e: unknown) => Promise<ApiErrorBody>,
  closing: () => boolean = () => false,
): Handlers {
  // wrap は fn の結果を Result にする。fn が投げても(同期でも、Error でない値でも)、失敗の結果にして返す。
  const wrap =
    <P, T>(fn: (params: P) => T | Promise<T>) =>
    async (params: P): Promise<Result<T>> => {
      if (closing()) return { ok: false, error: closingError };
      try {
        return { ok: true, value: await fn(params) };
      } catch (e) {
        // marshal が同期で投げても reject しても(渡された変換が決まりを破っても)、理由をログに残し、画面には internal を返す
        const error = await Promise.resolve()
          .then(() => marshal(e))
          .catch((err: unknown): ApiErrorBody => {
            console.error("予期しないエラー", { err: errorText(err) });
            return internalError;
          });
        return { ok: false, error };
      }
    };
  const s = service;
  return {
    tree: wrap(() => s.tree()),
    currentWorks: wrap(() => s.currentWorks()),
    warnings: wrap(() => s.warnings()),
    repos: wrap(() => s.repos()),
    createWorkspace: wrap((p) => s.createWorkspace(p.name)),
    createTask: wrap((p) => s.createTask(p.input)),
    timeline: wrap((p) => s.timeline(p.agentId)),
    commands: wrap((p) => s.commands(p.agentId)),
    rewrite: wrap((p) => s.rewrite(p.agentId, p.messageId, p.text)),
    models: wrap((p) => s.models(p.ai)),
    appliedModel: wrap((p) => s.appliedModel(p.agentId, p.choice)),
    setModel: wrap((p) => s.setModel(p.agentId, p.choice)),
    setSpawnModel: wrap((p) => s.setSpawnModel(p.taskId, p.choice)),
    addAttachment: wrap((p) => s.addAttachment(p.agentId, p.name, p.data)),
    removeAttachment: wrap((p) => s.removeAttachment(p.agentId, p.attachmentId)),
    attachmentData: wrap((p) => s.attachmentData(p.agentId, p.attachmentId)),
    send: wrap((p) => s.send(p.agentId, p.text, p.attachments)),
    interrupt: wrap((p) => s.interrupt(p.agentId)),
    respondPermission: wrap((p) => s.respondPermission(p.agentId, p.requestId, p.allow)),
    answerQuestion: wrap((p) => s.answerQuestion(p.agentId, p.requestId, p.answers)),
    changes: wrap((p) => s.changes(p.agentId, p.worktree)),
    pullRequest: wrap((p) => s.pullRequest(p.agentId, p.worktree)),
    requestPullRequest: wrap((p) => s.requestPullRequest(p.agentId, p.worktree)),
    renameTask: wrap((p) => s.renameTask(p.taskId, p.title)),
    moveTask: wrap((p) => s.moveTask(p.taskId, p.groupId)),
    checkClose: wrap((p) => s.checkClose(p.taskId)),
    closeTask: wrap((p) => s.closeTask(p.taskId)),
    discardTask: wrap((p) => s.discardTask(p.taskId)),
    archiveTask: wrap((p) => s.archiveTask(p.taskId)),
    restoreTask: wrap((p) => s.restoreTask(p.taskId)),
    closeAgent: wrap((p) => s.closeAgent(p.agentId)),
    reopenAgent: wrap((p) => s.reopenAgent(p.agentId)),
    checkDeleteAgents: wrap((p) => s.checkDeleteAgents(p.agentIds)),
    deleteAgents: wrap((p) => s.deleteAgents(p.agentIds, p.discard)),
    setViewing: wrap((p) => s.setViewing(p.agentId)),
    closeWorkspace: wrap((p) => s.closeWorkspace(p.name, p.removeDir)),
    openPolicy: wrap((p) => s.openPolicy(p.name)),
    policy: wrap((p) => s.policy(p.name)),
    savePolicy: wrap((p) => s.savePolicy(p.name, p.text, p.base)),
    setSpecReview: wrap((p) => s.setSpecReview(p.name, p.on)),
    setSandbox: wrap((p) => s.setSandbox(p.name, p.on)),
    renameWorkspace: wrap((p) => s.renameWorkspace(p.name, p.title)),
    createGroup: wrap((p) => s.createGroup(p.name, p.title)),
    renameGroup: wrap((p) => s.renameGroup(p.name, p.groupId, p.title)),
    removeGroup: wrap((p) => s.removeGroup(p.name, p.groupId)),
    settings: wrap(() => s.settings()),
    saveLocations: wrap((p) => s.saveLocations(p.input)),
    saveAISettings: wrap((p) => s.saveAISettings(p.input)),
    saveKeepClosed: wrap((p) => s.saveKeepClosed(p.count)),
    setRemote: wrap((p) => s.setRemote(p.on)),
    remoteStatus: wrap(() => s.remoteStatus()),
    issueRemoteCode: wrap(() => s.issueRemoteCode()),
    connectRemote: wrap((p) => s.connectRemote(p.address, p.code)),
    approveRemote: wrap((p) => s.approveRemote(p.id)),
    rejectRemote: wrap((p) => s.rejectRemote(p.id)),
    revokeRemote: wrap((p) => s.revokeRemote(p.id)),
    changeRemoteAddress: wrap((p) => s.changeRemoteAddress(p.id, p.address)),
    renewRemoteKey: wrap(() => s.renewRemoteKey()),
    remoteTasks: wrap((p) => s.remoteTasks(p.peerId)),
    remoteTimeline: wrap((p) => s.remoteTimeline(p.peerId, p.agentId)),
    sendRemote: wrap((p) => s.sendRemote(p.peerId, p.agentId, p.text, p.sendId)),
    setRemoteSend: wrap((p) => s.setRemoteSend(p.id, p.allow)),
    checkLocation: wrap((p) => s.checkLocation(p.path)),
    suggestedRepoRoot: wrap(() => s.suggestedRepoRoot()),
    pickFolder: wrap(() => s.pickFolder()),
    openUrl: wrap((p) => s.openUrl(p.url)),
    copyText: wrap((p) => s.copyText(p.text)),
    saveSvg: wrap((p) => s.saveSvg(p.text)),
    planUsage: wrap(() => s.planUsage()),
    activities: wrap((p) => s.activities(p.agentId)),
    contextUsage: wrap((p) => s.contextUsage(p.agentId)),
  };
}
