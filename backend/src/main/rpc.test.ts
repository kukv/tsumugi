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

// 受け手を 1 つずつ書くので、抜けと、投げないことを確かめる。

// 予期しないエラーはログに出すので、テストの出力を汚さないように止める
let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  logged.mockRestore();
  await stopLive();
});

// requestKeys は TsumugiRPC の bun の要求の名前。satisfies で、抜けも余りも型の誤りにする
const requestKeys = {
  tree: true,
  warnings: true,
  repos: true,
  createWorkspace: true,
  createTask: true,
  timeline: true,
  commands: true,
  models: true,
  appliedModel: true,
  setModel: true,
  addAttachment: true,
  removeAttachment: true,
  attachmentData: true,
  send: true,
  rewrite: true,
  interrupt: true,
  respondPermission: true,
  answerQuestion: true,
  changes: true,
  pullRequest: true,
  requestPullRequest: true,
  renameTask: true,
  checkClose: true,
  closeTask: true,
  discardTask: true,
  archiveTask: true,
  restoreTask: true,
  setViewing: true,
  closeWorkspace: true,
  openPolicy: true,
  policy: true,
  savePolicy: true,
  setSpecReview: true,
  setSandbox: true,
  renameWorkspace: true,
  settings: true,
  saveLocations: true,
  checkLocation: true,
  suggestedRepoRoot: true,
  pickFolder: true,
  openUrl: true,
  planUsage: true,
  contextUsage: true,
} as const satisfies Record<keyof TsumugiRPC["bun"]["requests"], true>;

function env(ws: readonly workspace.Workspace[] = []) {
  const e = newEnv(ws, [], []);
  return { ...e, h: handlers(e.s, errorMarshaler(e.deps.settings)) };
}

describe("handlers", () => {
  test("受け手は要求と同じ数だけある", () => {
    const { h } = env();
    expect(Object.keys(h).sort()).toEqual(Object.keys(requestKeys).sort());
  });

  test("成功は ok と値で返す", async () => {
    const { h } = env();
    expect(await h.warnings(undefined)).toEqual({ ok: true, value: ["版が違います"] });
    expect(await h.checkLocation({ path: fspathtest.path("/src") })).toEqual({
      ok: true,
      value: { exists: true, repos: 2 },
    });
  });

  test("値の無い要求は value が undefined", async () => {
    const { h } = env();
    expect(await h.setViewing({ agentId: "" })).toEqual({ ok: true, value: undefined });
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
    e.git.defaultName = branch.zeroName;
    e.git.remote = [branch.newName("develop"), branch.newName("trunk")];

    const got = await e.h.createTask({
      input: {
        workspace: "alpha",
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

  test("変換そのものが reject しても internal を返す", async () => {
    const e = newEnv([], [], []);
    const h = handlers(e.s, () => Promise.reject(new Error("変換が壊れた")));
    expect(await h.timeline({ agentId: "x" })).toEqual({
      ok: false,
      error: { code: "internal", message: "予期しないエラーが起きました" },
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

  test("URL を開けなければ internal を返す", async () => {
    const e = newEnv([], [], []);
    const s = new Service({ ...e.deps, openExternal: () => false });
    const h = handlers(s, errorMarshaler(e.deps.settings));
    expect(await h.openUrl({ url: "https://github.com/" })).toEqual({
      ok: false,
      error: { code: "internal", message: "予期しないエラーが起きました" },
    });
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

  test("どの要求も同じく断る", async () => {
    const e = newEnv([], [], []);
    const h = handlers(e.s, errorMarshaler(e.deps.settings), () => true);
    expect(await h.tree(undefined)).toEqual({
      ok: false,
      error: { code: "conflict", message: "アプリを終了しています" },
    });
    expect(await h.pickFolder(undefined)).toEqual({
      ok: false,
      error: { code: "conflict", message: "アプリを終了しています" },
    });
  });
});
