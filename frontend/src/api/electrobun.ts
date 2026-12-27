// Electrobun 版の Api。bun への要求(TsumugiRPC の bun.requests)を Api のメソッドに写す。
// electrobun/view には頼らず、main.tsx が作った request を受け取るので、偽の request でテストできる
import type { TsumugiRPC } from "../../../backend/src/rpc/schema";
import { type Api, apiErrorFrom, blocker, item, model, task, workspace } from "./client";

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

// 一覧の null を [] にそろえる(契約は [] を返すが、届いた値に null があっても崩れないように)
async function list<T, U>(run: Promise<T[] | null>, each: (v: T) => U): Promise<U[]> {
  return ((await run) ?? []).map(each);
}

const same = <T>(v: T): T => v;

export function createElectrobunApi(request: Request): Api {
  return {
    tree: () => list(call(request, "tree", undefined), workspace),
    warnings: () => list(call(request, "warnings", undefined), same),
    repos: () => list(call(request, "repos", undefined), same),
    createWorkspace: (name) => call(request, "createWorkspace", { name }),
    createTask: async (input) => task(await call(request, "createTask", { input })),
    timeline: (agentId) => list(call(request, "timeline", { agentId }), item),
    commands: (agentId) => list(call(request, "commands", { agentId }), same),
    rewrite: (agentId, messageId, text) => call(request, "rewrite", { agentId, messageId, text }),
    models: () => list(call(request, "models", undefined), model),
    appliedModel: (agentId) => call(request, "appliedModel", { agentId }),
    setModel: (taskId, choice) => call(request, "setModel", { taskId, choice }),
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
    checkClose: (taskId) => list(call(request, "checkClose", { taskId }), blocker),
    closeTask: (taskId) => call(request, "closeTask", { taskId }),
    discardTask: (taskId) => call(request, "discardTask", { taskId }),
    archiveTask: (taskId) => call(request, "archiveTask", { taskId }),
    restoreTask: (taskId) => call(request, "restoreTask", { taskId }),
    setViewing: (agentId) => call(request, "setViewing", { agentId }),
    closeWorkspace: (name, removeDir) => call(request, "closeWorkspace", { name, removeDir }),
    openPolicy: (name) => call(request, "openPolicy", { name }),
    policy: (name) => call(request, "policy", { name }),
    savePolicy: (name, text, base) => call(request, "savePolicy", { name, text, base }),
    setSpecReview: (name, on) => call(request, "setSpecReview", { name, on }),
    setSandbox: (name, on) => call(request, "setSandbox", { name, on }),
    renameWorkspace: (name, title) => call(request, "renameWorkspace", { name, title }),
    settings: async () => {
      const s = await call(request, "settings", undefined);
      return { ...s, repoRoots: s.repoRoots ?? [] };
    },
    saveLocations: (input) => call(request, "saveLocations", { input }),
    checkLocation: (path) => call(request, "checkLocation", { path }),
    suggestedRepoRoot: () => call(request, "suggestedRepoRoot", undefined),
    pickFolder: () => call(request, "pickFolder", undefined),
    openUrl: (url) => call(request, "openUrl", { url }),
    planUsage: () => call(request, "planUsage", undefined),
    contextUsage: (agentId) => call(request, "contextUsage", { agentId }),
  };
}
