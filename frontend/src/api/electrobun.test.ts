import { describe, expect, it } from "vitest";
import type { TsumugiRPC } from "../../../backend/src/rpc/schema";
import { type Api, ApiError } from "./client";
import { createElectrobunApi, maxRequestTime, type Request } from "./electrobun";

type Requests = TsumugiRPC["bun"]["requests"];

// 偽の request。method ごとに返す結果を決め、呼ばれた引数を残す
function fakeRequest(results: Partial<{ [M in keyof Requests]: Requests[M]["response"] | Error }>) {
  const calls: [string, unknown][] = [];
  const request: Request = async (method, params) => {
    calls.push([method, params]);
    const result = results[method];
    if (result instanceof Error) throw result;
    if (result === undefined) throw new Error(`${method} の結果がありません`);
    return result as never;
  };
  return { request, calls };
}

const input = {
  workspace: "home-lab",
  groupId: "group",
  name: "fix-login",
  repos: [{ repo: "/Users/me/ghq/github.com/kukv/tsumugi", base: "" }],
  firstMessage: "",
};

type Case<K extends keyof Api> = {
  args: Parameters<Api[K]>;
  params: Requests[K]["params"];
  value: Extract<Requests[K]["response"], { ok: true }>["value"];
};

const choice = { ai: "claude" as const, model: "model", effort: "effort" };
const attachments = ["attachment"];
const answers = [{ question: "question", labels: ["label"], other: "other" }];
const kinds = {
  research: { model: "", effort: "" },
  design: { model: "", effort: "" },
  implementation: { model: "", effort: "" },
  review: { model: "", effort: "" },
};
const ai = {
  claude: { enabled: true, model: "", effort: "", kinds },
  openai: { enabled: false, model: "", effort: "", kinds },
  lead: choice,
  agent: choice,
  preferred: "claude" as const,
  threshold: 80,
};
const locations = { repoRoots: ["repoRoot"], workspaceRoot: "workspaceRoot" };
const taskView = {
  id: "t1",
  name: "name",
  title: "title",
  workspace: "workspace",
  groupId: "group",
  spawnChoice: { ai: "claude" as const, model: "", effort: "" },
  agents: [],
  outcomes: [],
};
const policy = { text: "text", exists: true };
const usageWindow = { name: "5h", percent: 1, resetsAt: "" };

// Api のメソッドごとの引数と、bun へ送る params、bun が返す値(画面にそのまま届く)。引数の値はどれも違うので、取り違えると落ちる。
// 型が同じ要求(closeTask と discardTask など)の取り違えは型検査では見つからないので、ここで確かめる
const wiring: { [K in keyof Api]: Case<K> } = {
  tree: {
    args: [],
    params: undefined,
    value: [
      {
        name: "name",
        title: "title",
        dir: "dir",
        repos: ["repo"],
        specReview: true,
        sandbox: true,
        groups: [{ id: "group", title: "Login" }],
        tasks: [taskView],
        archivedTasks: [],
      },
    ],
  },
  currentWorks: {
    args: [],
    params: undefined,
    value: [{ agentId: "agent", text: "Bash: bun test", detail: "bun test" }],
  },
  warnings: { args: [], params: undefined, value: ["warning"] },
  repos: { args: [], params: undefined, value: [{ path: "path", name: "name", label: "label", problem: "" }] },
  createWorkspace: { args: ["name"], params: { name: "name" }, value: undefined },
  createTask: { args: [input], params: { input }, value: taskView },
  timeline: { args: ["agent"], params: { agentId: "agent" }, value: [] },
  commands: {
    args: ["agent"],
    params: { agentId: "agent" },
    value: [{ name: "name", description: "description", argumentHint: "" }],
  },
  rewrite: {
    args: ["agent", "message", "text"],
    params: { agentId: "agent", messageId: "message", text: "text" },
    value: undefined,
  },
  models: { args: ["claude"], params: { ai: "claude" }, value: [{ id: "id", name: "name", efforts: ["low"] }] },
  appliedModel: {
    args: ["agent", choice],
    params: { agentId: "agent", choice },
    value: { model: "model", effort: "effort" },
  },
  setModel: { args: ["agent", choice], params: { agentId: "agent", choice }, value: undefined },
  setSpawnModel: { args: ["task", choice], params: { taskId: "task", choice }, value: undefined },
  addAttachment: {
    args: ["agent", "name", "data"],
    params: { agentId: "agent", name: "name", data: "data" },
    value: { id: "id", name: "name", size: 1, image: false },
  },
  removeAttachment: {
    args: ["agent", "attachment"],
    params: { agentId: "agent", attachmentId: "attachment" },
    value: undefined,
  },
  attachmentData: {
    args: ["agent", "attachment"],
    params: { agentId: "agent", attachmentId: "attachment" },
    value: { media: "media", data: "data" },
  },
  send: {
    args: ["agent", "text", attachments],
    params: { agentId: "agent", text: "text", attachments },
    value: undefined,
  },
  interrupt: { args: ["agent"], params: { agentId: "agent" }, value: undefined },
  respondPermission: {
    args: ["agent", "request", true],
    params: { agentId: "agent", requestId: "request", allow: true },
    value: undefined,
  },
  answerQuestion: {
    args: ["agent", "request", answers],
    params: { agentId: "agent", requestId: "request", answers },
    value: undefined,
  },
  changes: {
    args: ["agent", "worktree"],
    params: { agentId: "agent", worktree: "worktree" },
    value: { files: 1, added: 2, deleted: 3, uncommitted: 4, canOpenPullRequest: true },
  },
  pullRequest: {
    args: ["agent", "worktree"],
    params: { agentId: "agent", worktree: "worktree" },
    value: {
      exists: true,
      notHosted: false,
      number: 1,
      url: "url",
      title: "title",
      state: "open",
      review: "none",
      ci: "none",
    },
  },
  requestPullRequest: {
    args: ["agent", "worktree"],
    params: { agentId: "agent", worktree: "worktree" },
    value: undefined,
  },
  renameTask: { args: ["task", "title"], params: { taskId: "task", title: "title" }, value: undefined },
  checkClose: {
    args: ["task"],
    params: { taskId: "task" },
    value: [{ agent: "agent", worktree: "worktree", uncommitted: ["file"], unpushed: 1, submodules: false }],
  },
  closeTask: { args: ["task"], params: { taskId: "task" }, value: undefined },
  discardTask: { args: ["task"], params: { taskId: "task" }, value: undefined },
  archiveTask: { args: ["task"], params: { taskId: "task" }, value: undefined },
  restoreTask: { args: ["task"], params: { taskId: "task" }, value: undefined },
  closeAgent: { args: ["agent"], params: { agentId: "agent" }, value: undefined },
  reopenAgent: { args: ["agent"], params: { agentId: "agent" }, value: undefined },
  checkDeleteAgents: {
    args: [["agent"]],
    params: { agentIds: ["agent"] },
    value: [{ agentId: "agent", uncommitted: ["file"], unpushed: 1, submodules: false, disposable: false }],
  },
  deleteAgents: {
    args: [["agent"], true],
    params: { agentIds: ["agent"], discard: true },
    value: [{ agentId: "agent", uncommitted: ["file"], unpushed: 1, submodules: false, disposable: false }],
  },
  setViewing: { args: ["agent"], params: { agentId: "agent" }, value: undefined },
  closeWorkspace: {
    args: ["name", true],
    params: { name: "name", removeDir: true },
    value: { dirKept: true, dir: "dir" },
  },
  openPolicy: { args: ["name"], params: { name: "name" }, value: undefined },
  policy: { args: ["name"], params: { name: "name" }, value: policy },
  savePolicy: {
    args: ["name", "text", "base"],
    params: { name: "name", text: "text", base: "base" },
    value: { saved: true, current: policy },
  },
  setSpecReview: { args: ["name", false], params: { name: "name", on: false }, value: undefined },
  setSandbox: { args: ["name", false], params: { name: "name", on: false }, value: undefined },
  renameWorkspace: { args: ["name", "title"], params: { name: "name", title: "title" }, value: undefined },
  createGroup: {
    args: ["name", "title"],
    params: { name: "name", title: "title" },
    value: { id: "group", title: "title" },
  },
  renameGroup: {
    args: ["name", "group", "title"],
    params: { name: "name", groupId: "group", title: "title" },
    value: undefined,
  },
  removeGroup: { args: ["name", "group"], params: { name: "name", groupId: "group" }, value: undefined },
  moveTask: { args: ["task", "group"], params: { taskId: "task", groupId: "group" }, value: undefined },
  settings: {
    args: [],
    params: undefined,
    value: {
      repoRoots: ["repoRoot"],
      workspaceRoot: "workspaceRoot",
      ready: true,
      ai,
      keepClosed: 5,
      remote: true,
      codexUnavailable: "",
    },
  },
  saveLocations: { args: [locations], params: { input: locations }, value: undefined },
  saveAISettings: { args: [ai], params: { input: ai }, value: undefined },
  saveKeepClosed: { args: [3], params: { count: 3 }, value: undefined },
  setRemote: { args: [true], params: { on: true }, value: undefined },
  remoteStatus: {
    args: [],
    params: undefined,
    value: {
      code: "code",
      addresses: [{ name: "name", address: "address" }],
      peers: [
        {
          id: "id",
          name: "name",
          number: "number",
          address: "address",
          connected: true,
          problem: null,
          canListTasks: true,
          canReadTimeline: false,
          canSend: false,
          acceptsSend: false,
        },
      ],
      request: { id: "id", name: "name", number: "number" },
      waitingNumber: null,
      blocked: null,
      listenError: null,
      canRenewKey: true,
    },
  },
  issueRemoteCode: { args: [], params: undefined, value: undefined },
  connectRemote: { args: ["address", "code"], params: { address: "address", code: "code" }, value: undefined },
  approveRemote: { args: ["id"], params: { id: "id" }, value: undefined },
  rejectRemote: { args: ["id"], params: { id: "id" }, value: undefined },
  revokeRemote: { args: ["id"], params: { id: "id" }, value: undefined },
  changeRemoteAddress: { args: ["id", "address"], params: { id: "id", address: "address" }, value: undefined },
  renewRemoteKey: { args: [], params: undefined, value: undefined },
  remoteTasks: {
    args: ["peer"],
    params: { peerId: "peer" },
    value: [
      {
        title: "title",
        tasks: [
          {
            id: "task",
            title: "title",
            agents: [{ id: "agent", role: "lead", status: "unknown", closed: false, name: "", title: "" }],
          },
        ],
      },
    ],
  },
  remoteTimeline: {
    args: ["peer", "agent"],
    params: { peerId: "peer", agentId: "agent" },
    value: { omitted: 0, items: [] },
  },
  sendRemote: {
    args: ["peer", "agent", "text", "send"],
    params: { peerId: "peer", agentId: "agent", text: "text", sendId: "send" },
    value: "unknown",
  },
  setRemoteSend: { args: ["id", true], params: { id: "id", allow: true }, value: undefined },
  checkLocation: { args: ["path"], params: { path: "path" }, value: { exists: true, repos: 2 } },
  suggestedRepoRoot: { args: [], params: undefined, value: "root" },
  pickFolder: { args: [], params: undefined, value: "folder" },
  openUrl: { args: ["url"], params: { url: "url" }, value: undefined },
  copyText: { args: ["text"], params: { text: "text" }, value: undefined },
  saveSvg: { args: ["text"], params: { text: "text" }, value: "diagram.svg" },
  planUsage: {
    args: [],
    params: undefined,
    value: [{ ai: "claude", windows: [usageWindow], takenAt: "" }],
  },
  activities: {
    args: ["agent"],
    params: { agentId: "agent" },
    value: [{ id: "id", kind: "job", description: "description", detail: "detail", background: true }],
  },
  contextUsage: {
    args: ["agent"],
    params: { agentId: "agent" },
    value: { known: true, percent: 1, tokens: 2, maxTokens: 3, high: false },
  },
};

describe("createElectrobunApi の結線", () => {
  it.each(Object.entries(wiring))("%s は同じ名前の要求に引数を名前でまとめて送り、値を返す", async (name, c) => {
    const calls: [string, unknown][] = [];
    // 要求ごとの値の型は表で確かめているので、偽の request は型を合わせるだけにする
    const request = (async (method: string, params: unknown) => {
      calls.push([method, params]);
      return { ok: true, value: c.value };
    }) as Request;
    const api = createElectrobunApi(request);

    const got: unknown = await Reflect.apply(Reflect.get(api, name), api, c.args);

    expect(calls).toEqual([[name, c.params]]);
    // オブジェクトと配列の引数は、写しではなく渡されたものをそのまま送る
    for (const arg of c.args) {
      if (typeof arg === "object") expect(Object.values(calls[0]?.[1] ?? {})).toContain(arg);
    }
    expect(got).toEqual(c.value);
  });
});

describe("createElectrobunApi", () => {
  it("要求の上限を外す(1 秒を超える要求を途中で切らない)", () => {
    expect(maxRequestTime).toBe(Infinity);
  });

  it("need_base で断られたら、repo・repoPath・candidates のそろった ApiError にする", async () => {
    const { request } = fakeRequest({
      createTask: {
        ok: false,
        error: {
          code: "need_base",
          message: "デフォルトブランチが分かりません",
          repo: "github.com/kukv/tsumugi",
          repoPath: "/Users/me/ghq/github.com/kukv/tsumugi",
          candidates: ["main", "develop"],
        },
      },
    });

    const error = await createElectrobunApi(request)
      .createTask(input)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: "need_base",
      message: "デフォルトブランチが分かりません",
      repo: "github.com/kukv/tsumugi",
      repoPath: "/Users/me/ghq/github.com/kukv/tsumugi",
      candidates: ["main", "develop"],
      repos: [],
      reasons: [],
    });
  });

  it("fetch_failed のリポと理由を ApiError に持たせる", async () => {
    const { request } = fakeRequest({
      createTask: {
        ok: false,
        error: { code: "fetch_failed", message: "取得できません", repos: ["/r/a"], reasons: ["timeout"] },
      },
    });

    const error = await createElectrobunApi(request)
      .createTask(input)
      .catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: "fetch_failed",
      repo: "",
      repoPath: "",
      candidates: [],
      repos: ["/r/a"],
      reasons: ["timeout"],
    });
  });

  it("要求そのものが失敗したら、中の文を出さずに予期しないエラーにする", async () => {
    const cause = new Error("RPC request timed out.");
    const { request } = fakeRequest({ tree: cause, settings: { ok: false, error: { nope: 1 } } as never });
    const api = createElectrobunApi(request);

    const error = await api.tree().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "internal", message: "予期しないエラーが起きました", cause });

    // 形の壊れた失敗の中身も予期しないエラーにする
    expect(await api.settings().catch((e: unknown) => e)).toMatchObject({
      code: "internal",
      message: "予期しないエラーが起きました",
    });
  });

  it.each([{ code: 1 }, { code: "conflict" }])(
    "code が文字でないか message の無い失敗 %o は予期しないエラーにする",
    async (body) => {
      const { request } = fakeRequest({ settings: { ok: false, error: body } as never });

      const error = await createElectrobunApi(request)
        .settings()
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        code: "internal",
        message: "予期しないエラーが起きました",
        repo: "",
        repoPath: "",
        candidates: [],
        repos: [],
        reasons: [],
      });
    },
  );
});
