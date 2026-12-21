import { Call } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Service } from "../../bindings/github.com/kukv/tsumugi/internal/desktop";
import { ApiError, createApi } from "./client";

vi.mock("../../bindings/github.com/kukv/tsumugi/internal/desktop", () => ({
  Service: {
    CheckClose: vi.fn(),
    CreateTask: vi.fn(),
    GhqRepos: vi.fn(),
    Timeline: vi.fn(),
    Tree: vi.fn(),
    Warnings: vi.fn(),
  },
}));

// Wails が拒否するときの値。message には Go のエラー文(内部のパスを含みうる)がそのまま入る
function rejected(cause: unknown): Error {
  return Object.assign(new Call.RuntimeError("open /Users/someone/secret: permission denied"), { cause });
}

const input = { workspace: "home-lab", name: "fix-login", repo: "github.com/kukv/tsumugi", base: "", firstMessage: "" };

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
      // Go のエラー文(パス)を画面に出さない
      expect((error as ApiError).message).toBe("予期しないエラーが起きました");
      // 元の拒否の値は調べるために cause に残す
      expect((error as ApiError).cause).toBeInstanceOf(Call.RuntimeError);
    }
  });

  it("一覧が null で届いても [] にする", async () => {
    vi.mocked(Service.Tree).mockResolvedValue(null);
    vi.mocked(Service.Warnings).mockResolvedValue(null);
    vi.mocked(Service.GhqRepos).mockResolvedValue(null);
    vi.mocked(Service.Timeline).mockResolvedValue(null);
    vi.mocked(Service.CheckClose).mockResolvedValue(null);
    const api = createApi();

    expect(await api.tree()).toEqual([]);
    expect(await api.warnings()).toEqual([]);
    expect(await api.ghqRepos()).toEqual([]);
    expect(await api.timeline("a1")).toEqual([]);
    expect(await api.checkClose("t1")).toEqual([]);
  });

  it("返す型の中の一覧が null なら [] にする", async () => {
    const task = { id: "t1", name: "fix-login", workspace: "home-lab", solo: true, agents: null };
    vi.mocked(Service.Tree).mockResolvedValue([
      { name: "home-lab", repos: null, tasks: [task] },
      { name: "empty", repos: ["github.com/kukv/tsumugi"], tasks: null },
    ]);
    vi.mocked(Service.CreateTask).mockResolvedValue(task);
    vi.mocked(Service.Timeline).mockResolvedValue([
      { kind: "work", at: "", role: "", text: "", requestId: "", toolName: "", input: "", permission: "", tools: null },
    ]);
    vi.mocked(Service.CheckClose).mockResolvedValue([{ agent: "a", worktree: "/w", uncommitted: null, unpushed: 1 }]);
    const api = createApi();

    const tree = await api.tree();
    expect(tree[0].repos).toEqual([]);
    expect(tree[0].tasks[0].agents).toEqual([]);
    expect(tree[1].tasks).toEqual([]);
    expect(tree[1].repos).toEqual(["github.com/kukv/tsumugi"]);
    expect((await api.createTask(input)).agents).toEqual([]);
    expect((await api.timeline("a1"))[0].tools).toEqual([]);
    expect((await api.checkClose("t1"))[0].uncommitted).toEqual([]);
  });
});
