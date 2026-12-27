import { describe, expect, it } from "vitest";
import type { TsumugiRPC } from "../../../backend/src/rpc/schema";
import { ApiError } from "./client";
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
  name: "fix-login",
  repos: [{ repo: "/Users/me/ghq/github.com/kukv/tsumugi", base: "" }],
  firstMessage: "",
};

describe("createElectrobunApi", () => {
  it("要求の上限を外す(1 秒を超える要求を途中で切らない)", () => {
    expect(maxRequestTime).toBe(Infinity);
  });

  it("引数を名前でまとめて渡し、成功の値を返す", async () => {
    const task = { id: "t1", name: "fix-login", title: "fix-login", agents: [], outcomes: [] };
    const { request, calls } = fakeRequest({
      createTask: { ok: true, value: task },
      tree: { ok: true, value: [] },
      checkLocation: { ok: true, value: { exists: true, repos: 2 } },
      send: { ok: true },
      requestPullRequest: { ok: true },
      openUrl: { ok: true },
    } as never);
    const api = createElectrobunApi(request);

    expect(await api.createTask(input)).toEqual(task);
    expect(await api.tree()).toEqual([]);
    expect(await api.checkLocation("/Users/me/ghq")).toEqual({ exists: true, repos: 2 });
    expect(await api.send("a1", "こんにちは", ["f1"])).toBeUndefined();
    await api.requestPullRequest("a1", "aurora");
    await api.openUrl("https://example.com");
    expect(calls).toEqual([
      ["createTask", { input }],
      ["tree", undefined],
      ["checkLocation", { path: "/Users/me/ghq" }],
      ["send", { agentId: "a1", text: "こんにちは", attachments: ["f1"] }],
      ["requestPullRequest", { agentId: "a1", worktree: "aurora" }],
      ["openUrl", { url: "https://example.com" }],
    ]);
  });

  it("成功の結果の形は契約の型で確かめる(as never を使わない)", async () => {
    const task = {
      id: "t1",
      name: "fix-login",
      title: "fix-login",
      workspace: "home-lab",
      model: "",
      effort: "",
      agents: [],
      outcomes: [],
    };
    const { request } = fakeRequest({
      createTask: { ok: true, value: task },
      checkLocation: { ok: true, value: { exists: true, repos: 2 } },
      createWorkspace: { ok: true, value: undefined },
    });
    const api = createElectrobunApi(request);

    expect(await api.createTask(input)).toEqual(task);
    expect(await api.checkLocation("/Users/me/ghq")).toEqual({ exists: true, repos: 2 });
    expect(await api.createWorkspace("home-lab")).toBeUndefined();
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

  it("一覧が null で届いても [] にそろえる", async () => {
    const { request } = fakeRequest({
      tree: {
        ok: true,
        value: [
          {
            name: "w",
            dir: "/w",
            repos: null,
            tasks: [{ id: "t1", name: "n", title: "n", agents: null, outcomes: null }],
            archivedTasks: null,
          },
        ],
      },
      warnings: { ok: true, value: null },
      timeline: { ok: true, value: [{ kind: "tool", tools: null, questions: [{ question: "q", options: null }] }] },
      checkClose: { ok: true, value: [{ agent: "a", worktree: "/w", uncommitted: null, unpushed: 0 }] },
      settings: { ok: true, value: { ready: true, repoRoots: null, workspaceRoot: "/w" } },
    } as never);
    const api = createElectrobunApi(request);

    expect(await api.tree()).toMatchObject([{ repos: [], tasks: [{ agents: [], outcomes: [] }], archivedTasks: [] }]);
    expect(await api.warnings()).toEqual([]);
    expect(await api.timeline("a1")).toMatchObject([{ tools: [], questions: [{ options: [] }] }]);
    expect(await api.checkClose("t1")).toMatchObject([{ uncommitted: [] }]);
    expect(await api.settings()).toMatchObject({ repoRoots: [] });
  });

  it("作ったタスクの一覧が null なら [] にする", async () => {
    const created = createElectrobunApi(
      fakeRequest({
        createTask: {
          ok: true,
          value: { id: "t1", name: "fix-login", title: "fix-login", workspace: "home-lab", agents: null },
        },
      } as never).request,
    );
    expect((await created.createTask(input)).agents).toEqual([]);
  });

  it("closeWorkspace は名前とディレクトリを消すかをそのまま渡し、結果を返す", async () => {
    const { request, calls } = fakeRequest({
      closeWorkspace: { ok: true, value: { dirKept: true, dir: "/ws/alpha" } },
    });

    const got = await createElectrobunApi(request).closeWorkspace("alpha", true);

    expect(calls).toEqual([["closeWorkspace", { name: "alpha", removeDir: true }]]);
    expect(got).toEqual({ dirKept: true, dir: "/ws/alpha" });
  });

  it("setSandbox は名前と切り替えの値をそのまま渡す", async () => {
    const { request, calls } = fakeRequest({ setSandbox: { ok: true, value: undefined } });

    await createElectrobunApi(request).setSandbox("alpha", false);

    expect(calls).toEqual([["setSandbox", { name: "alpha", on: false }]]);
  });

  it("renameWorkspace は名前と新しい表示名をそのまま渡す", async () => {
    const { request, calls } = fakeRequest({ renameWorkspace: { ok: true, value: undefined } });

    await createElectrobunApi(request).renameWorkspace("alpha", "自宅");

    expect(calls).toEqual([["renameWorkspace", { name: "alpha", title: "自宅" }]]);
  });

  it("openPolicy と setSpecReview は名前と切り替えの値をそのまま渡す", async () => {
    const { request, calls } = fakeRequest({
      openPolicy: { ok: true, value: undefined },
      setSpecReview: { ok: true, value: undefined },
    });
    const api = createElectrobunApi(request);

    await api.openPolicy("alpha");
    await api.setSpecReview("alpha", false);

    expect(calls).toEqual([
      ["openPolicy", { name: "alpha" }],
      ["setSpecReview", { name: "alpha", on: false }],
    ]);
  });

  it("savePolicy は text と base を取り違えずに渡す", async () => {
    const saved = { saved: true, current: { text: "後", exists: true } };
    const { request, calls } = fakeRequest({ savePolicy: { ok: true, value: saved } });

    expect(await createElectrobunApi(request).savePolicy("alpha", "後", "前")).toEqual(saved);

    expect(calls).toEqual([["savePolicy", { name: "alpha", text: "後", base: "前" }]]);
  });
});
