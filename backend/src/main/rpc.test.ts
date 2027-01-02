import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import path from "node:path";
import { wsTools } from "../app/orchestration/tools";
import * as branch from "../domain/branch/branch";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import { maxRequestTime, type TsumugiRPC } from "../rpc/schema";
import { errorMarshaler } from "./errors";
import { newEnv, leadTask, stopLive } from "./helpers.test";
import { handlers } from "./rpc";
import { Service } from "./service";

// 受け手を 1 つずつ書くので、結線と、投げないことを確かめる。

// 予期しないエラーはログに出すので、テストの出力を汚さないように止める
let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  logged.mockRestore();
  await stopLive();
});

type Requests = TsumugiRPC["bun"]["requests"];

type Case<K extends keyof Requests> = { params: Requests[K]["params"]; args: unknown[] };

const taskInput = {
  workspace: "workspace",
  groupId: "group",
  name: "name",
  repos: [{ repo: "repo", base: "base" }],
  firstMessage: "first",
};
const choice = { ai: "claude" as const, model: "model", effort: "effort" };
const attachments = ["attachment"];
const agentIds = ["agent"];
const answers = [{ question: "question", labels: ["label"], other: "other" }];
const kinds = {
  research: { model: "", effort: "" },
  design: { model: "", effort: "" },
  implementation: { model: "", effort: "" },
  review: { model: "", effort: "" },
};
const aiInput = {
  claude: { enabled: true, model: "", effort: "", kinds },
  openai: { enabled: false, model: "", effort: "", kinds },
  lead: choice,
  agent: choice,
  preferred: "claude" as const,
  threshold: 80,
};
const locations = { repoRoots: ["repoRoot"], workspaceRoot: "workspaceRoot" };

// 要求ごとの params と、Service のメソッドに渡る引数。引数の値はどれも違うので、取り違えると落ちる。
// 型が同じ要求(closeTask と discardTask など)の取り違えは型検査では見つからないので、ここで確かめる
const wiring: { [K in keyof Requests]: Case<K> } = {
  tree: { params: undefined, args: [] },
  currentWorks: { params: undefined, args: [] },
  warnings: { params: undefined, args: [] },
  repos: { params: undefined, args: [] },
  createWorkspace: { params: { name: "name" }, args: ["name"] },
  createTask: { params: { input: taskInput }, args: [taskInput] },
  timeline: { params: { agentId: "agent" }, args: ["agent"] },
  commands: { params: { agentId: "agent" }, args: ["agent"] },
  rewrite: { params: { agentId: "agent", messageId: "message", text: "text" }, args: ["agent", "message", "text"] },
  models: { params: { ai: "claude" }, args: ["claude"] },
  appliedModel: { params: { agentId: "agent", choice }, args: ["agent", choice] },
  setModel: { params: { agentId: "agent", choice }, args: ["agent", choice] },
  setSpawnModel: { params: { taskId: "task", choice }, args: ["task", choice] },
  addAttachment: { params: { agentId: "agent", name: "name", data: "data" }, args: ["agent", "name", "data"] },
  removeAttachment: { params: { agentId: "agent", attachmentId: "attachment" }, args: ["agent", "attachment"] },
  attachmentData: { params: { agentId: "agent", attachmentId: "attachment" }, args: ["agent", "attachment"] },
  send: { params: { agentId: "agent", text: "text", attachments }, args: ["agent", "text", attachments] },
  interrupt: { params: { agentId: "agent" }, args: ["agent"] },
  respondPermission: {
    params: { agentId: "agent", requestId: "request", allow: true },
    args: ["agent", "request", true],
  },
  answerQuestion: { params: { agentId: "agent", requestId: "request", answers }, args: ["agent", "request", answers] },
  changes: { params: { agentId: "agent", worktree: "worktree" }, args: ["agent", "worktree"] },
  pullRequest: { params: { agentId: "agent", worktree: "worktree" }, args: ["agent", "worktree"] },
  requestPullRequest: { params: { agentId: "agent", worktree: "worktree" }, args: ["agent", "worktree"] },
  renameTask: { params: { taskId: "task", title: "title" }, args: ["task", "title"] },
  checkClose: { params: { taskId: "task" }, args: ["task"] },
  closeTask: { params: { taskId: "task" }, args: ["task"] },
  discardTask: { params: { taskId: "task" }, args: ["task"] },
  archiveTask: { params: { taskId: "task" }, args: ["task"] },
  restoreTask: { params: { taskId: "task" }, args: ["task"] },
  closeAgent: { params: { agentId: "agent" }, args: ["agent"] },
  reopenAgent: { params: { agentId: "agent" }, args: ["agent"] },
  checkDeleteAgents: { params: { agentIds }, args: [agentIds] },
  deleteAgents: { params: { agentIds, discard: true }, args: [agentIds, true] },
  setViewing: { params: { agentId: "agent" }, args: ["agent"] },
  closeWorkspace: { params: { name: "name", removeDir: true }, args: ["name", true] },
  openPolicy: { params: { name: "name" }, args: ["name"] },
  policy: { params: { name: "name" }, args: ["name"] },
  savePolicy: { params: { name: "name", text: "text", base: "base" }, args: ["name", "text", "base"] },
  setSpecReview: { params: { name: "name", on: false }, args: ["name", false] },
  setSandbox: { params: { name: "name", on: false }, args: ["name", false] },
  renameWorkspace: { params: { name: "name", title: "title" }, args: ["name", "title"] },
  createGroup: { params: { name: "name", title: "title" }, args: ["name", "title"] },
  renameGroup: { params: { name: "name", groupId: "group", title: "title" }, args: ["name", "group", "title"] },
  removeGroup: { params: { name: "name", groupId: "group" }, args: ["name", "group"] },
  moveTask: { params: { taskId: "task", groupId: "group" }, args: ["task", "group"] },
  settings: { params: undefined, args: [] },
  saveLocations: { params: { input: locations }, args: [locations] },
  saveAISettings: { params: { input: aiInput }, args: [aiInput] },
  saveKeepClosed: { params: { count: 3 }, args: [3] },
  setRemote: { params: { on: true }, args: [true] },
  remoteStatus: { params: undefined, args: [] },
  issueRemoteCode: { params: undefined, args: [] },
  connectRemote: { params: { address: "address", code: "code" }, args: ["address", "code"] },
  approveRemote: { params: { id: "id" }, args: ["id"] },
  rejectRemote: { params: { id: "id" }, args: ["id"] },
  revokeRemote: { params: { id: "id" }, args: ["id"] },
  changeRemoteAddress: { params: { id: "id", address: "address" }, args: ["id", "address"] },
  renewRemoteKey: { params: undefined, args: [] },
  remoteTasks: { params: { peerId: "peer" }, args: ["peer"] },
  remoteTimeline: { params: { peerId: "peer", agentId: "agent" }, args: ["peer", "agent"] },
  sendRemote: {
    params: { peerId: "peer", agentId: "agent", text: "text", sendId: "send" },
    args: ["peer", "agent", "text", "send"],
  },
  setRemoteSend: { params: { id: "id", allow: true }, args: ["id", true] },
  checkLocation: { params: { path: "path" }, args: ["path"] },
  suggestedRepoRoot: { params: undefined, args: [] },
  pickFolder: { params: undefined, args: [] },
  openUrl: { params: { url: "url" }, args: ["url"] },
  copyText: { params: { text: "text" }, args: ["text"] },
  saveSvg: { params: { text: "text" }, args: ["text"] },
  planUsage: { params: undefined, args: [] },
  activities: { params: { agentId: "agent" }, args: ["agent"] },
  contextUsage: { params: { agentId: "agent" }, args: ["agent"] },
};

function env(ws: readonly workspace.Workspace[] = []) {
  const e = newEnv(ws, [], []);
  return { ...e, h: handlers(e.s, errorMarshaler(e.deps.settings)) };
}

describe("handlers の結線", () => {
  test.each(Object.entries(wiring))("%s は同じ名前の Service のメソッドに引数を渡し、結果を返す", async (name, c) => {
    const calls: unknown[][] = [];
    const mark = { from: name };
    // どのメソッドも呼ばれた名前と引数を残すだけの偽物なので、型は Service として渡す
    const service = new Proxy(
      {},
      {
        get:
          (_, method) =>
          (...args: unknown[]) => {
            calls.push([method, ...args]);
            return mark;
          },
      },
    ) as Service;
    const h = handlers(service, () => Promise.reject(new Error("呼ばれないはず")));

    const handler = Reflect.get(h, name) as (params: unknown) => Promise<unknown>;
    const got = await handler(c.params);

    expect(calls).toEqual([[name, ...c.args]]);
    // オブジェクトと配列の引数は、写しではなく届いたものをそのまま渡す
    for (const [i, arg] of c.args.entries()) expect(calls[0]?.[i + 1]).toBe(arg);
    expect(got).toEqual({ ok: true, value: mark });
  });
});

describe("handlers", () => {
  test("成功は ok と値で返す", async () => {
    const { h } = env();
    expect(await h.warnings(undefined)).toEqual({ ok: true, value: ["版が違います"] });
    expect(await h.checkLocation({ path: fspathtest.path("/src") })).toEqual({
      ok: true,
      value: { exists: true, repos: 2 },
    });
  });

  test("入力の誤りは validation で返し、投げない", async () => {
    const { h } = env();
    const got = await h.timeline({ agentId: "x" });
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.error.code).toBe("validation");
  });

  // タスクの作成が need_base で断られたら、画面に code・repo・repoPath・candidates が届く(Review Focus 2)
  test("need_base は repo・repoPath・candidates つきで返す", async () => {
    const e = env([workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), [])]);
    // デフォルトブランチが分からず、リモートに候補がある
    e.git.defaultName = undefined;
    e.git.remote = [branch.newName("develop"), branch.newName("trunk")];

    const got = await e.h.createTask({
      input: {
        workspace: "alpha",
        groupId: "",
        name: "feature/login",
        repos: [{ repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"), base: "" }],
        firstMessage: "",
      },
    });
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.error).toEqual({
      code: "need_base",
      message: `${fspathtest.path("/ghq/github.com/kukv/tsumugi")} のデフォルトブランチを選んでください`,
      repo: path.join("ghq", "github.com", "kukv", "tsumugi"),
      repoPath: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
      candidates: ["develop", "trunk"],
    });
  });

  // 変換が同期で投げても(決まりを破っても)、受け手は reject せず internal を返し、理由をログに残す
  test("変換そのものが同期で投げても internal を返す", async () => {
    const e = newEnv([], [], []);
    const h = handlers(e.s, () => {
      throw new Error("変換が壊れた");
    });
    expect(await h.timeline({ agentId: "x" })).toEqual({
      ok: false,
      error: { code: "internal", message: "予期しないエラーが起きました" },
    });
    expect(logged).toHaveBeenCalledWith("予期しないエラー", { err: "変換が壊れた" });
  });

  // Electrobun の既定の上限は 1 秒で、ブランチの取得や push、フォルダ選びが切れるので、bun の側も上限を外す
  test("要求の上限は無い", () => {
    expect(maxRequestTime).toBe(Infinity);
  });

  // 受け手の中で Error でない値が投げられても、画面は時間切れを待たず、すぐ internal を受け取る(Review Focus 2)
  test("文字列が投げられても internal を返す", async () => {
    const e = env();
    const s: Service = e.s;
    const tree = spyOn(s, "tree").mockImplementation(() => {
      throw "壊れた";
    });
    const pick = spyOn(s, "pickFolder").mockImplementation(() => Promise.reject("取り消せません"));
    try {
      expect(await e.h.tree(undefined)).toEqual({
        ok: false,
        error: { code: "internal", message: "予期しないエラーが起きました" },
      });
      expect(await e.h.pickFolder(undefined)).toEqual({
        ok: false,
        error: { code: "internal", message: "予期しないエラーが起きました" },
      });
    } finally {
      tree.mockRestore();
      pick.mockRestore();
    }
  });
});

// T4 からの申し送り: 終わり始めたら、画面の要求で claude を起動し直さない。
// Manager の closing は消えたセッションの始め直しを止めるだけで、send の起動は止めないので、受け手で断る。
describe("終わり始めたあと", () => {
  test("終わる前の send はエージェントを起動する(下のテストの前提)", async () => {
    const { tk, a } = leadTask();
    const e = newEnv([], [tk], []);
    const h = handlers(e.s, errorMarshaler(e.deps.settings), () => false);
    expect(await h.send({ agentId: a.id.toString(), text: "直して", attachments: [] })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(e.cli.starts().length).toBeGreaterThan(0);
  });

  test("send はサービスを呼ばずに conflict で断り、エージェントを起動しない", async () => {
    const { tk, a } = leadTask();
    const e = newEnv([], [tk], []);
    let closing = false;
    const h = handlers(e.s, errorMarshaler(e.deps.settings), () => closing);
    // 終わり始める(stopAll を流す)
    closing = true;
    await e.sessions.stopAll();
    const send = spyOn(e.s, "send");
    try {
      expect(await h.send({ agentId: a.id.toString(), text: "直して", attachments: [] })).toEqual({
        ok: false,
        error: { code: "conflict", message: "アプリを終了しています" },
      });
      expect(send).not.toHaveBeenCalled();
      expect(e.cli.starts()).toEqual([]);
    } finally {
      send.mockRestore();
    }
  });

  // 受け手を通らないアプリの中の道具(ws_msg)も、終わり始めたら claude を起動しない(Manager が断る)
  test("ws_msg はリードを起動しない", async () => {
    const { tk, a } = leadTask();
    const e = newEnv([], [tk], []);
    await e.sessions.stopAll();
    const ws = wsTools(a.role, a.id, e.deps.orchestration, false).find((t) => t.name === "ws_msg");
    if (ws === undefined) throw new Error("ws_msg がありません");
    // 溜めただけ(QueuedError)なので、道具は受け付けたと答える。次に起動したときに届く。溜めたことはログに残す(出力には出さない)
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await ws.handle({ to: "orchestrator", text: "終わりました" })).toEqual({
        text: "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。",
        isError: false,
      });
      expect(warn).toHaveBeenCalledWith("ws_msg の宛先を起動できず、溜めました", expect.anything());
    } finally {
      warn.mockRestore();
    }
    expect(e.cli.starts()).toEqual([]);
  });
});
