import { Call } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Service } from "../../bindings/github.com/kukv/tsumugi/internal/desktop";
import { ApiError, createApi } from "./client";

// 本物の runtime は読み込むと window を見るタイマーを仕掛け、jsdom を片付けたあとに鳴って落ちる。拒否の値の型だけ借りる
vi.mock("@wailsio/runtime", () => ({
  Call: { RuntimeError: class RuntimeError extends Error {} },
}));

vi.mock("../../bindings/github.com/kukv/tsumugi/internal/desktop", () => ({
  Service: {
    CheckClose: vi.fn(),
    CloseWorkspace: vi.fn(),
    CreateTask: vi.fn(),
    PromoteTask: vi.fn(),
    Repos: vi.fn(),
    Settings: vi.fn(),
    Timeline: vi.fn(),
    Tree: vi.fn(),
    Warnings: vi.fn(),
  },
}));

// Wails が拒否するときの値。message には Go のエラー文(内部のパスを含みうる)がそのまま入る
function rejected(cause: unknown): Error {
  return Object.assign(new Call.RuntimeError("open /Users/someone/secret: permission denied"), { cause });
}

const input = {
  workspace: "home-lab",
  name: "fix-login",
  repos: [{ repo: "/Users/me/ghq/github.com/kukv/tsumugi", base: "" }],
  firstMessage: "",
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("createApi", () => {
  it("拒否された呼び出しの cause を ApiError にする", async () => {
    vi.mocked(Service.CreateTask).mockRejectedValue(
      rejected({ code: "need_base", message: "デフォルトブランチが分かりません", candidates: ["main"] }),
    );

    const error = await createApi()
      .createTask(input)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("need_base");
    expect((error as ApiError).candidates).toEqual(["main"]);
    expect((error as ApiError).message).toBe("デフォルトブランチが分かりません");
  });

  it("need_base のリポと fetch_failed のリポを ApiError に持たせる", async () => {
    vi.mocked(Service.CreateTask)
      .mockRejectedValueOnce(
        rejected({
          code: "need_base",
          message: "選んでください",
          repo: "ghq/github.com/kukv/tsumugi",
          repoPath: "/Users/me/ghq/github.com/kukv/tsumugi",
          candidates: [],
        }),
      )
      .mockRejectedValueOnce(
        rejected({
          code: "fetch_failed",
          message: "取得できませんでした",
          repos: ["/Users/me/src/a", 1, "/Users/me/src/b"],
          reasons: ["timeout", "denied"],
        }),
      );
    const api = createApi();

    const needBase = (await api.createTask(input).catch((e: unknown) => e)) as ApiError;
    expect(needBase.repo).toBe("ghq/github.com/kukv/tsumugi");
    expect(needBase.repoPath).toBe("/Users/me/ghq/github.com/kukv/tsumugi");
    expect(needBase.repos).toEqual([]);
    expect(needBase.reasons).toEqual([]);
    const fetchFailed = (await api.createTask(input).catch((e: unknown) => e)) as ApiError;
    expect(fetchFailed.code).toBe("fetch_failed");
    // 文字列でないものは捨てる(candidates と同じ)
    expect(fetchFailed.repos).toEqual(["/Users/me/src/a", "/Users/me/src/b"]);
    expect(fetchFailed.reasons).toEqual(["timeout", "denied"]);
    expect(fetchFailed.repo).toBe("");
  });

  it("昇格の拒否も ApiError にし、昇格したタスクの一覧が null なら [] にする", async () => {
    const promote = { taskId: "t1", repos: [{ repo: "github.com/kukv/a", base: "" }], firstMessage: "" };
    vi.mocked(Service.PromoteTask)
      .mockRejectedValueOnce(
        rejected({ code: "fetch_failed", message: "取得できませんでした", repos: ["github.com/kukv/a"], reasons: ["timeout"] }),
      )
      .mockResolvedValueOnce({
        task: { id: "t1", name: "fix-login", title: "fix-login", workspace: "home-lab", solo: false, agents: null },
        warning: "オーケストレーターは付きましたが、引き継ぎを渡せませんでした",
      });
    const api = createApi();

    const error = (await api.promoteTask(promote).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("fetch_failed");
    expect(error.repos).toEqual(["github.com/kukv/a"]);
    expect(error.reasons).toEqual(["timeout"]);
    const result = await api.promoteTask(promote);
    expect(result.task.agents).toEqual([]);
    expect(result.warning).toBe("オーケストレーターは付きましたが、引き継ぎを渡せませんでした");
    expect(Service.PromoteTask).toHaveBeenLastCalledWith(promote);
  });

  it("cause がないか形が違えば code は internal", async () => {
    const causes = [undefined, null, '{"code":"conflict","message":"x"}', { code: 1, message: "x" }, { code: "conflict" }];
    for (const cause of causes) {
      vi.mocked(Service.Tree).mockRejectedValue(rejected(cause));

      const error = await createApi()
        .tree()
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("internal");
      expect((error as ApiError).candidates).toEqual([]);
      expect((error as ApiError).repo).toBe("");
      expect((error as ApiError).repoPath).toBe("");
      expect((error as ApiError).repos).toEqual([]);
      expect((error as ApiError).reasons).toEqual([]);
      // Go のエラー文(パス)を画面に出さない
      expect((error as ApiError).message).toBe("予期しないエラーが起きました");
      // 元の拒否の値は調べるために cause に残す
      expect((error as ApiError).cause).toBeInstanceOf(Call.RuntimeError);
    }
  });

  it("一覧が null で届いても [] にする", async () => {
    vi.mocked(Service.Tree).mockResolvedValue(null);
    vi.mocked(Service.Warnings).mockResolvedValue(null);
    vi.mocked(Service.Repos).mockResolvedValue(null);
    vi.mocked(Service.Timeline).mockResolvedValue(null);
    vi.mocked(Service.CheckClose).mockResolvedValue(null);
    const api = createApi();

    expect(await api.tree()).toEqual([]);
    expect(await api.warnings()).toEqual([]);
    expect(await api.repos()).toEqual([]);
    expect(await api.timeline("a1")).toEqual([]);
    expect(await api.checkClose("t1")).toEqual([]);
  });

  it("返す型の中の一覧が null なら [] にする", async () => {
    const task = { id: "t1", name: "fix-login", title: "fix-login", workspace: "home-lab", solo: true, agents: null };
    vi.mocked(Service.Tree).mockResolvedValue([
      { name: "home-lab", dir: "/Users/me/dev/workspaces/home-lab", repos: null, tasks: [task] },
      { name: "empty", dir: "/Users/me/dev/workspaces/empty", repos: ["/Users/me/ghq/github.com/kukv/tsumugi"], tasks: null },
    ]);
    vi.mocked(Service.CreateTask).mockResolvedValue(task);
    vi.mocked(Service.Timeline).mockResolvedValue([
      { kind: "work", at: "", role: "", text: "", from: "", to: "", outgoing: false, requestId: "", toolName: "", input: "", permission: "", failure: "", tools: null, questions: null },
      {
        kind: "question",
        at: "",
        role: "",
        text: "",
        from: "",
        to: "",
        outgoing: false,
        failure: "",
        requestId: "q1",
        toolName: "AskUserQuestion",
        input: "",
        permission: "pending",
        tools: [],
        questions: [{ text: "色は？", header: "色", multiSelect: false, options: null, answer: "" }],
      },
    ]);
    vi.mocked(Service.CheckClose).mockResolvedValue([{ agent: "a", worktree: "/w", uncommitted: null, unpushed: 1 }]);
    vi.mocked(Service.Settings).mockResolvedValue({
      terminalCommand: "",
      defaultTerminalCommand: "",
      repoRoots: null,
      workspaceRoot: "",
      ready: false,
    });
    const api = createApi();

    const tree = await api.tree();
    expect(tree[0].repos).toEqual([]);
    expect(tree[0].tasks[0].agents).toEqual([]);
    expect(tree[1].tasks).toEqual([]);
    expect(tree[1].repos).toEqual(["/Users/me/ghq/github.com/kukv/tsumugi"]);
    expect((await api.createTask(input)).agents).toEqual([]);
    const timeline = await api.timeline("a1");
    expect(timeline[0].tools).toEqual([]);
    expect(timeline[0].questions).toEqual([]);
    expect(timeline[1].questions[0].options).toEqual([]);
    expect((await api.checkClose("t1"))[0].uncommitted).toEqual([]);
    expect((await api.settings()).repoRoots).toEqual([]);
  });
});

describe("closeWorkspace", () => {
  it("名前とディレクトリを消すかをそのまま渡し、結果を返す", async () => {
    vi.mocked(Service.CloseWorkspace).mockResolvedValue({ dirKept: true, dir: "/ws/alpha" });

    const got = await createApi().closeWorkspace("alpha", true);

    expect(Service.CloseWorkspace).toHaveBeenCalledWith("alpha", true);
    expect(got).toEqual({ dirKept: true, dir: "/ws/alpha" });
  });
});
