// 画面(webview)と bun の間の契約。Electrobun の RPCSchema の形を、型だけで書く。
// rpc/ は electrobun を import しないので、形が合うことは main/index.ts で確かめる。
// Electrobun の形に当てはめるには、interface ではなく type で書く必要がある。

import type {
  ActivityView,
  AgentRemainsView,
  AISettingsView,
  AI,
  AgentStatus,
  AnswerInput,
  AppliedModelView,
  AttachmentDataView,
  AttachmentView,
  BlockerView,
  ChangesView,
  ChoiceView,
  CommandView,
  ContextUsageView,
  CreateTaskInput,
  CurrentWorkView,
  GroupView,
  ItemView,
  LocationView,
  LocationsInput,
  ModelView,
  PlanUsageView,
  PolicySavedView,
  PolicyView,
  PullRequestView,
  RemoteTimelineView,
  RemoteView,
  RemoteWorkspaceView,
  RepoOptionView,
  SettingsView,
  SpawnChoiceView,
  TaskView,
  WorkspaceClosedView,
  WorkspaceView,
} from "./views";

// 要求の上限。Electrobun の既定は 1 秒で、ブランチの取得や push、フォルダ選びが切れるので、bun と webview の両側で外す
export const maxRequestTime = Infinity;

// 失敗の中身。code ごとに添える値がある。need_base は repo・repoPath と candidates、fetch_failed は repos と reasons
export type ApiErrorBody = {
  code: "validation" | "not_found" | "conflict" | "need_base" | "fetch_failed" | "internal";
  message: string;
  repo?: string;
  repoPath?: string;
  candidates?: string[];
  repos?: string[];
  reasons?: string[];
};

// Electrobun は投げた例外の message しか運ばないので、要求はどれも結果の型で返す
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiErrorBody };

type Request<Params, Value> = { params: Params; response: Result<Value> };

export type TsumugiRPC = {
  bun: {
    // 名前は画面の Api のメソッドと同じ。params は引数をまとめたもので、引数が無ければ undefined
    requests: {
      tree: Request<undefined, WorkspaceView[]>;
      currentWorks: Request<undefined, CurrentWorkView[]>;
      warnings: Request<undefined, string[]>;
      repos: Request<undefined, RepoOptionView[]>;
      createWorkspace: Request<{ name: string }, void>;
      createTask: Request<{ input: CreateTaskInput }, TaskView>;
      timeline: Request<{ agentId: string }, ItemView[]>;
      commands: Request<{ agentId: string }, CommandView[]>;
      rewrite: Request<{ agentId: string; messageId: string; text: string }, void>;
      models: Request<{ ai: AI }, ModelView[]>;
      appliedModel: Request<{ agentId: string; choice: ChoiceView }, AppliedModelView>;
      setModel: Request<{ agentId: string; choice: ChoiceView }, void>;
      setSpawnModel: Request<{ taskId: string; choice: SpawnChoiceView }, void>;
      addAttachment: Request<{ agentId: string; name: string; data: string }, AttachmentView>;
      removeAttachment: Request<{ agentId: string; attachmentId: string }, void>;
      attachmentData: Request<{ agentId: string; attachmentId: string }, AttachmentDataView>;
      send: Request<{ agentId: string; text: string; attachments: string[] }, void>;
      interrupt: Request<{ agentId: string }, void>;
      respondPermission: Request<{ agentId: string; requestId: string; allow: boolean }, void>;
      answerQuestion: Request<{ agentId: string; requestId: string; answers: AnswerInput[] }, void>;
      changes: Request<{ agentId: string; worktree: string }, ChangesView>;
      pullRequest: Request<{ agentId: string; worktree: string }, PullRequestView>;
      requestPullRequest: Request<{ agentId: string; worktree: string }, void>;
      renameTask: Request<{ taskId: string; title: string }, void>;
      moveTask: Request<{ taskId: string; groupId: string }, void>;
      checkClose: Request<{ taskId: string }, BlockerView[]>;
      closeTask: Request<{ taskId: string }, void>;
      discardTask: Request<{ taskId: string }, void>;
      archiveTask: Request<{ taskId: string }, void>;
      restoreTask: Request<{ taskId: string }, void>;
      closeAgent: Request<{ agentId: string }, void>;
      reopenAgent: Request<{ agentId: string }, void>;
      checkDeleteAgents: Request<{ agentIds: string[] }, AgentRemainsView[]>;
      deleteAgents: Request<{ agentIds: string[]; discard: boolean }, AgentRemainsView[]>;
      setViewing: Request<{ agentId: string }, void>;
      closeWorkspace: Request<{ name: string; removeDir: boolean }, WorkspaceClosedView>;
      openPolicy: Request<{ name: string }, void>;
      policy: Request<{ name: string }, PolicyView>;
      savePolicy: Request<{ name: string; text: string; base: string }, PolicySavedView>;
      setSpecReview: Request<{ name: string; on: boolean }, void>;
      setSandbox: Request<{ name: string; on: boolean }, void>;
      renameWorkspace: Request<{ name: string; title: string }, void>;
      createGroup: Request<{ name: string; title: string }, GroupView>;
      renameGroup: Request<{ name: string; groupId: string; title: string }, void>;
      removeGroup: Request<{ name: string; groupId: string }, void>;
      settings: Request<undefined, SettingsView>;
      saveLocations: Request<{ input: LocationsInput }, void>;
      saveAISettings: Request<{ input: AISettingsView }, void>;
      saveKeepClosed: Request<{ count: number }, void>;
      setRemote: Request<{ on: boolean }, void>;
      remoteStatus: Request<undefined, RemoteView>;
      issueRemoteCode: Request<undefined, void>;
      connectRemote: Request<{ address: string; code: string }, void>;
      approveRemote: Request<{ id: string }, void>;
      rejectRemote: Request<{ id: string }, void>;
      revokeRemote: Request<{ id: string }, void>;
      changeRemoteAddress: Request<{ id: string; address: string }, void>;
      renewRemoteKey: Request<undefined, void>;
      remoteTasks: Request<{ peerId: string }, RemoteWorkspaceView[]>;
      remoteTimeline: Request<{ peerId: string; agentId: string }, RemoteTimelineView>;
      sendRemote: Request<{ peerId: string; agentId: string; text: string; sendId: string }, "sent" | "unknown">;
      setRemoteSend: Request<{ id: string; allow: boolean }, void>;
      checkLocation: Request<{ path: string }, LocationView>;
      suggestedRepoRoot: Request<undefined, string>;
      pickFolder: Request<undefined, string>;
      openUrl: Request<{ url: string }, void>;
      copyText: Request<{ text: string }, void>;
      saveSvg: Request<{ text: string }, string>;
      planUsage: Request<undefined, PlanUsageView[]>;
      activities: Request<{ agentId: string }, ActivityView[]>;
      contextUsage: Request<{ agentId: string }, ContextUsageView>;
    };
    // 画面から bun へのメッセージは無い
    messages: Record<never, never>;
  };
  webview: {
    // bun から画面への要求は無い
    requests: Record<never, never>;
    // agentEvent・agentStatus・agentActivities・taskChanged は Publisher(main/publisher.ts)が app の出来事として送る。ID と種類だけを載せ、画面はクエリを無効化して取り直す。
    // taskChanged はエージェントが増えた・ブランチを切った・ソロから移した・表示名の変更で、画面はツリーを取り直す。
    // attentionOpen は OS の通知が押されたとき(main/compose.ts。窓を前に出してから送る)で、画面はその確認の位置を開く。
    // remoteChanged はリモート接続の接続コード、許可を待つ相手、覚えた相手のどれかが変わったことで、画面は状態を取り直す。
    // remoteTasksChanged はつないだ相手のタスクの一覧が変わったことで、画面はその相手の一覧を取り直す。
    // remoteTimelineChanged はつないだ相手の会話が変わったことで、画面はその会話を取り直す。agentId は相手の PC のもの。
    // windowFrame は窓の大きさが変わるたびに送る全画面かどうか(main/electrobun.ts)。
    messages: {
      agentEvent: { agentId: string; kind: string };
      agentStatus: { agentId: string; status: AgentStatus };
      agentActivities: { agentId: string };
      taskChanged: { taskId: string };
      attentionOpen: { taskId: string; agentId: string; requestId: string };
      windowFrame: { fullscreen: boolean };
      remoteChanged: Record<string, never>;
      remoteTasksChanged: { peerId: string };
      remoteTimelineChanged: { peerId: string; agentId: string };
    };
  };
};
