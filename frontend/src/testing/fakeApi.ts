import { ApiError, type Api, type ItemView } from "../api/client";
import {
  cleanRemains,
  sampleChanges,
  sampleCommands,
  sampleNoPullRequest,
  sampleLead,
  sampleLeadTimeline,
  sampleModels,
  sampleOpenAIModels,
  samplePixel,
  samplePolicy,
  samplePullRequest,
  sampleRemote,
  sampleRepos,
  sampleSettings,
  sampleTask,
  sampleTeamAgent,
  sampleTeamAgentTimeline,
  sampleTimeline,
  sampleTree,
} from "./samples";

// 時系列の既定。リードのいるタスクの 2 体はそれぞれの会話、ほかは sampleTimeline
const timelines: Record<string, ItemView[]> = {
  [sampleLead.id]: sampleLeadTimeline,
  [sampleTeamAgent.id]: sampleTeamAgentTimeline,
};

/** 解決しない Promise を返す。読み込み中の Story 用。 */
export const pending = (): Promise<never> => new Promise<never>(() => {});

/** 予期しないエラーで失敗する。読み込み失敗の Story 用。 */
export const failing = (): Promise<never> => Promise.reject(new ApiError("internal", "予期しないエラーが起きました"));

/**
 * 偽の Api。既定はサンプルデータを返し、更新は何もせずに成功する。
 * メソッドごとに差し替える: fakeApi({ tree: pending }) / fakeApi({ timeline: failing }) / fakeApi({ send: vi.fn() })
 */
export function fakeApi(overrides: Partial<Api> = {}): Api {
  const base: Api = {
    tree: async () => sampleTree,
    currentWorks: async () => [],
    warnings: async () => [],
    repos: async () => sampleRepos,
    createWorkspace: async () => {},
    createTask: async ({ groupId }) => ({ ...sampleTask, groupId }),
    timeline: async (agentId) => timelines[agentId] ?? sampleTimeline,
    commands: async () => sampleCommands,
    models: async (ai) => (ai === "claude" ? sampleModels : sampleOpenAIModels),
    appliedModel: async () => ({ model: "", effort: "" }),
    setModel: async () => {},
    setSpawnModel: async () => {},
    addAttachment: async (_agentId, name, data) => ({
      id: `file-${name}`,
      name,
      size: data.length,
      image: name.endsWith(".png"),
    }),
    removeAttachment: async () => {},
    attachmentData: async () => ({ media: "image/png", data: samplePixel }),
    send: async () => {},
    rewrite: async () => {},
    interrupt: async () => {},
    respondPermission: async () => {},
    answerQuestion: async () => {},
    changes: async () => sampleChanges,
    pullRequest: async (agentId) => (agentId === sampleTeamAgent.id ? samplePullRequest : sampleNoPullRequest),
    requestPullRequest: async () => {},
    renameTask: async () => {},
    moveTask: async () => {},
    checkClose: async () => [],
    closeTask: async () => {},
    discardTask: async () => {},
    archiveTask: async () => {},
    restoreTask: async () => {},
    closeAgent: async () => {},
    reopenAgent: async () => {},
    checkDeleteAgents: async (agentIds) => agentIds.map(cleanRemains),
    deleteAgents: async () => [],
    setViewing: async () => {},
    closeWorkspace: async () => ({ dirKept: false, dir: "" }),
    openPolicy: async () => {},
    policy: async () => samplePolicy,
    savePolicy: async (_name, text) => ({ saved: true, current: { text, exists: true } }),
    setSpecReview: async () => {},
    setSandbox: async () => {},
    renameWorkspace: async () => {},
    createGroup: async (_name, title) => ({ id: "group-new", title }),
    renameGroup: async () => {},
    removeGroup: async () => {},
    settings: async () => sampleSettings,
    saveLocations: async () => {},
    saveAISettings: async () => {},
    saveKeepClosed: async () => {},
    setRemote: async () => {},
    remoteStatus: async () => sampleRemote,
    issueRemoteCode: async () => {},
    connectRemote: async () => {},
    approveRemote: async () => {},
    rejectRemote: async () => {},
    revokeRemote: async () => {},
    changeRemoteAddress: async () => {},
    renewRemoteKey: async () => {},
    remoteTasks: async () => [],
    remoteTimeline: async () => ({ omitted: 0, items: [] }),
    sendRemote: async () => "sent",
    setRemoteSend: async () => {},
    // 置き場所の数は sampleRepos から数える。ほかのフォルダはあるがリポジトリが無い
    checkLocation: async (path) => ({
      exists: true,
      repos: sampleRepos.filter((r) => r.path.startsWith(`${path}/`)).length,
    }),
    suggestedRepoRoot: async () => "",
    pickFolder: async () => "",
    openUrl: async () => {},
    copyText: async () => {},
    saveSvg: async () => "diagram.svg",
    // 使用率は既定では取れていない
    planUsage: async () => [],
    activities: async () => [],
    contextUsage: async () => ({ known: false, percent: 0, tokens: 0, maxTokens: 0, high: false }),
  };
  return { ...base, ...overrides };
}
