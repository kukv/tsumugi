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

// DesktopRequest は手元の画面でだけできる要求(desktop.ts)。ほかはコアが受ける。
type DesktopRequest = "pickFolder" | "openUrl" | "openPolicy";
export type DesktopHandlers = Pick<Handlers, DesktopRequest>;
export type CoreHandlers = Omit<Handlers, DesktopRequest>;

// ViewingHandlers は接続ごとの状態を変える受け手(connection.ts)。SharedHandlers はどの接続でも同じ受け手。
export type ViewingHandlers = Pick<CoreHandlers, "setViewing">;
export type SharedHandlers = Omit<CoreHandlers, keyof ViewingHandlers>;

// wrapper は、関数を要求の受け手にするものを返す。受け手は、関数が投げても(同期でも、Error でない値でも)、失敗の結果にして返す。
// marshal は投げられたものを画面に返す形にする(errors.ts の errorMarshaler)。
// closing は終わり始めたか(shutdown.ts の started)。終わり始めたら、関数を呼ばずに conflict で断る
// (stopAll のあとに届いた send などで claude を起動し直さないため)。
export function wrapper(
  marshal: (e: unknown) => Promise<ApiErrorBody>,
  closing: () => boolean = () => false,
): <P, T>(fn: (params: P) => T | Promise<T>) => (params: P) => Promise<Result<T>> {
  return (fn) => async (params) => {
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
}

// coreHandlers は service のメソッドを要求の受け手にする。marshal と closing は wrapper と同じ。
export function coreHandlers(
  service: Service,
  marshal: (e: unknown) => Promise<ApiErrorBody>,
  closing?: () => boolean,
): SharedHandlers {
  const wrap = wrapper(marshal, closing);
  const s = service;
  return {
    tree: wrap(() => s.tree()),
    warnings: wrap(() => s.warnings()),
    repos: wrap(() => s.repos()),
    createWorkspace: wrap((p) => s.createWorkspace(p.name)),
    createTask: wrap((p) => s.createTask(p.input)),
    timeline: wrap((p) => s.timeline(p.agentId)),
    commands: wrap((p) => s.commands(p.agentId)),
    rewrite: wrap((p) => s.rewrite(p.agentId, p.messageId, p.text)),
    models: wrap(() => s.models()),
    appliedModel: wrap((p) => s.appliedModel(p.agentId)),
    setModel: wrap((p) => s.setModel(p.taskId, p.choice)),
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
    checkClose: wrap((p) => s.checkClose(p.taskId)),
    closeTask: wrap((p) => s.closeTask(p.taskId)),
    discardTask: wrap((p) => s.discardTask(p.taskId)),
    archiveTask: wrap((p) => s.archiveTask(p.taskId)),
    restoreTask: wrap((p) => s.restoreTask(p.taskId)),
    closeAgent: wrap((p) => s.closeAgent(p.agentId)),
    reopenAgent: wrap((p) => s.reopenAgent(p.agentId)),
    closeWorkspace: wrap((p) => s.closeWorkspace(p.name, p.removeDir)),
    policy: wrap((p) => s.policy(p.name)),
    savePolicy: wrap((p) => s.savePolicy(p.name, p.text, p.base)),
    setSpecReview: wrap((p) => s.setSpecReview(p.name, p.on)),
    setSandbox: wrap((p) => s.setSandbox(p.name, p.on)),
    renameWorkspace: wrap((p) => s.renameWorkspace(p.name, p.title)),
    settings: wrap(() => s.settings()),
    saveLocations: wrap((p) => s.saveLocations(p.input)),
    checkLocation: wrap((p) => s.checkLocation(p.path)),
    suggestedRepoRoot: wrap(() => s.suggestedRepoRoot()),
    planUsage: wrap(() => s.planUsage()),
    contextUsage: wrap((p) => s.contextUsage(p.agentId)),
  };
}
