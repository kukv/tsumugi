import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as fspathtest from "../../fspathtest/fspathtest";
import type { ToolResult, ToolSpec } from "../session/cli";
import { QueuedError } from "../session/errors";
import { unasked } from "./helpers.test";
import type { Added } from "./service";
import type { Approved, Deleted } from "./tools";
import {
  type AddInput,
  addedText,
  type Member,
  membersText,
  type Spawned,
  type SpawnInput,
  type WsHandlers,
  wsTools,
} from "./tools";

// 偽の WsHandlers に届いた呼び出し。
type Call =
  | { op: "message"; caller: agent.ID; to: agent.Name; text: string }
  | { op: "list"; caller: agent.ID }
  | { op: "spawn"; caller: agent.ID; input: SpawnInput; review: boolean }
  | { op: "branch"; caller: agent.ID; name: branch.Name; worktree: agent.Name | undefined }
  | { op: "add"; caller: agent.ID; input: AddInput }
  | { op: "submitSpec"; caller: agent.ID; text: string }
  | { op: "approve" | "close" | "reopen"; caller: agent.ID; name: agent.Name }
  | { op: "delete"; caller: agent.ID; name: agent.Name | undefined; discard: boolean };

// fakeHandlers は届いた呼び出しを記録し、決めた結果を返す。fail を渡すと全部その値で投げる。
function fakeHandlers(
  res: {
    spawned?: Spawned;
    added?: Added;
    cut?: branch.Name;
    members?: Member[];
    messageError?: unknown;
    specError?: unknown;
    approved?: Approved;
    changed?: boolean;
    deleted?: Deleted;
    fail?: unknown;
  } = {},
): { h: WsHandlers; calls: Call[] } {
  const calls: Call[] = [];
  const h: WsHandlers = {
    async message(caller, to, text) {
      calls.push({ op: "message", caller, to, text });
      if (res.fail !== undefined) throw res.fail;
      if (res.messageError !== undefined) throw res.messageError;
    },
    async list(caller) {
      calls.push({ op: "list", caller });
      if (res.fail !== undefined) throw res.fail;
      return res.members ?? [];
    },
    async spawn(caller, input, review) {
      calls.push({ op: "spawn", caller, input, review });
      if (res.fail !== undefined) throw res.fail;
      if (res.spawned === undefined) throw new Error("spawned が無い");
      return res.spawned;
    },
    async branch(caller, name, worktree) {
      calls.push({ op: "branch", caller, name, worktree });
      if (res.fail !== undefined) throw res.fail;
      return res.cut ?? name;
    },
    async add(caller, input) {
      calls.push({ op: "add", caller, input });
      if (res.fail !== undefined) throw res.fail;
      if (res.added === undefined) throw new Error("added が無い");
      return res.added;
    },
    async submitSpec(caller, text) {
      calls.push({ op: "submitSpec", caller, text });
      if (res.fail !== undefined) throw res.fail;
      if (res.specError !== undefined) throw res.specError;
    },
    async approve(caller, name) {
      calls.push({ op: "approve", caller, name });
      if (res.fail !== undefined) throw res.fail;
      return res.approved ?? { approved: true, notified: true };
    },
    async close(caller, name) {
      calls.push({ op: "close", caller, name });
      if (res.fail !== undefined) throw res.fail;
      return res.changed ?? true;
    },
    async reopen(caller, name) {
      calls.push({ op: "reopen", caller, name });
      if (res.fail !== undefined) throw res.fail;
      return res.changed ?? true;
    },
    async delete(caller, name, discard) {
      calls.push({ op: "delete", caller, name, discard });
      if (res.fail !== undefined) throw res.fail;
      return res.deleted ?? { deleted: [], kept: [] };
    },
  };
  return { h, calls };
}

function find(tools: readonly ToolSpec[], name: string): ToolSpec {
  const t = tools.find((x) => x.name === name);
  if (t === undefined) throw new Error(`${name} が無い`);
  return t;
}

function callTool(tools: readonly ToolSpec[], name: string, args: Record<string, string>): Promise<ToolResult> {
  return find(tools, name).handle(args);
}

// テストの ws_ls に載せるエージェント 1 体。
function lsMember(name: string, owner: string, st: agent.Status): Member {
  const dir = fspath.newAbs(fspathtest.path(`/ws/alpha/tasks/fix-login/${name}`));
  const a = agent.newAgent(
    agent.newID(),
    agent.newName(name),
    repo.newPath(fspathtest.path(`/ghq/github.com/${owner}/${name}`)),
    dir,
    dir,
    branch.newName("fix-login"),
    branch.newName("main"),
    "approved",
  );
  return { agent: a, status: st };
}

describe("TestToolsByRole", () => {
  // 役割、道具の名前、ws_branch の引数
  const cases: [agent.Role, string[], string[]][] = [
    ["agent", ["ws_branch", "ws_ls", "ws_msg"], ["name"]],
    [
      "lead",
      ["ws_add", "ws_branch", "ws_close", "ws_delete", "ws_ls", "ws_msg", "ws_reopen", "ws_spawn"],
      ["name", "worktree"],
    ],
  ];
  // 役割は agent.Role で、どちらかに決まっている(役割の無い行は無い)
  for (const [role, want, branchArgs] of cases) {
    test(role, () => {
      const tools = wsTools(role, agent.newID(), fakeHandlers().h, false);
      expect(tools.map((t) => t.name).sort()).toEqual(want);
      const props: Record<string, string[]> = {};
      for (const t of tools) {
        expect(t.description).not.toBe("");
        props[t.name] = Object.keys(t.input).sort();
        for (const [k, v] of Object.entries(t.input)) {
          expect(v.description, `${t.name}.${k}`).not.toBe("");
        }
      }
      // timeline.build は ws_msg の入力の to と text を読むので、引数の名前は変えられない
      expect(props["ws_msg"]).toEqual(["text", "to"]);
      const msg = find(tools, "ws_msg").input;
      expect([msg["to"]?.optional, msg["text"]?.optional]).toEqual([false, false]);
      expect(props["ws_ls"]).toEqual([]);
      if (props["ws_spawn"] !== undefined) {
        expect(props["ws_spawn"]).toEqual(["ai", "branch", "effort", "instruction", "kind", "model", "repo", "title"]);
        const spawn = find(tools, "ws_spawn").input;
        const optional = ["repo", "title", "branch", "instruction"].map((k) => spawn[k]?.optional);
        expect(optional).toEqual([false, false, true, false]);
      }
      if (props["ws_add"] !== undefined) {
        expect(props["ws_add"]).toEqual(["base", "repo"]);
        const add = find(tools, "ws_add").input;
        expect([add["repo"]?.optional, add["base"]?.optional]).toEqual([false, true]);
      }
      expect(props["ws_branch"]).toEqual(branchArgs);
      // ws_branch の引数はどれも必須
      for (const k of branchArgs) {
        expect(find(tools, "ws_branch").input[k]?.optional, k).toBe(false);
      }
    });
  }
});

describe("TestToolsByRoleWithReview", () => {
  test("承認を求めるなら、エージェントに ws_spec、リードに ws_approve が加わる", () => {
    const member = wsTools("agent", agent.newID(), fakeHandlers().h, true);
    expect(member.map((t) => t.name).sort()).toEqual(["ws_branch", "ws_ls", "ws_msg", "ws_spec"]);
    expect(find(member, "ws_spec").input["text"]?.optional).toBe(false);
    const lead = wsTools("lead", agent.newID(), fakeHandlers().h, true);
    expect(lead.map((t) => t.name).sort()).toEqual([
      "ws_add",
      "ws_approve",
      "ws_branch",
      "ws_close",
      "ws_delete",
      "ws_ls",
      "ws_msg",
      "ws_reopen",
      "ws_spawn",
    ]);
    expect(find(lead, "ws_approve").input["name"]?.optional).toBe(false);
  });
});

describe("TestSpecTool", () => {
  test("本文を submitSpec に渡し、送ったと返す", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("agent", caller, h, true), "ws_spec", { text: "ログインを直す" });
    expect(res).toEqual({ text: "spec をリードに送りました。承認を待ってください", isError: false });
    expect(calls).toEqual([{ op: "submitSpec", caller, text: "ログインを直す" }]);
  });

  test("溜まっただけなら ws_msg と同じ文を返す", async () => {
    const { h } = fakeHandlers({ specError: new QueuedError({ cause: new Error("起動できません") }) });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await callTool(wsTools("agent", agent.newID(), h, true), "ws_spec", { text: "x" });
      expect(res).toEqual({
        text: "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。",
        isError: false,
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("ほかの失敗は道具のエラー", async () => {
    const { h } = fakeHandlers({ specError: new Error("だめ") });
    const res = await callTool(wsTools("agent", agent.newID(), h, true), "ws_spec", { text: "x" });
    expect(res).toEqual({ text: "だめ", isError: true });
  });
});

describe("TestApproveToolText", () => {
  test("通したら承認したと返す", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers({ approved: { approved: true, notified: true } });
    const res = await callTool(wsTools("lead", caller, h, true), "ws_approve", { name: "aurora" });
    expect(res).toEqual({ text: "aurora の spec を承認しました", isError: false });
    expect(calls).toEqual([{ op: "approve", caller, name: agent.newName("aurora") }]);
  });

  test("もう承認済みならそう返す", async () => {
    const { h } = fakeHandlers({ approved: { approved: false, notified: false } });
    const res = await callTool(wsTools("lead", agent.newID(), h, true), "ws_approve", {
      name: "aurora",
    });
    expect(res).toEqual({ text: "aurora の spec はもう承認済みです", isError: false });
  });

  test("承認したが知らせを届けられなければ、ws_msg で伝えるよう返す", async () => {
    const { h } = fakeHandlers({ approved: { approved: true, notified: false } });
    const res = await callTool(wsTools("lead", agent.newID(), h, true), "ws_approve", {
      name: "aurora",
    });
    expect(res).toEqual({
      text: "aurora の spec を承認しましたが、知らせを届けられませんでした。ws_msg で承認したことを伝えてください",
      isError: false,
    });
  });
});

describe("ws_close と ws_reopen", () => {
  const cases: ["close" | "reopen", boolean, string][] = [
    ["close", true, "aurora を閉じました。続きを頼むときは ws_reopen で開き直します"],
    ["close", false, "aurora はもう閉じています"],
    ["reopen", true, "aurora を開き直しました。ws_msg で指示を送ってください"],
    ["reopen", false, "aurora は閉じていません"],
  ];
  for (const [op, changed, text] of cases) {
    test(`${op} の結果が ${changed}`, async () => {
      const caller = agent.newID();
      const { h, calls } = fakeHandlers({ changed });
      expect(await callTool(wsTools("lead", caller, h, false), `ws_${op}`, { name: "aurora" })).toEqual({
        text,
        isError: false,
      });
      expect(calls).toEqual([{ op, caller, name: agent.newName("aurora") }]);
    });
  }

  test("ws_ls は閉じたエージェントの状態を closed と書く", () => {
    const m = lsMember("aurora", "kukv", "stopped");
    expect(membersText([{ ...m, agent: m.agent.with({ closed: true }) }])).toEndWith("、状態 closed");
  });
});

describe("ws_delete", () => {
  const a = lsMember("aurora", "kukv", "stopped").agent;
  const b = lsMember("stratus", "kukv", "stopped").agent.with({ title: agent.newTitle("通知の修正") });

  test("名前を省くと全部を頼み、消したものと、残したものと理由を返す", async () => {
    const caller = agent.newID();
    const dirtiness = new task.Dirtiness({ uncommitted: ["?? a.log"], unpushed: 2, submodules: true });
    const { h, calls } = fakeHandlers({ deleted: { deleted: [a], kept: [{ agent: b, dirtiness, stray: 2 }] } });
    expect(await callTool(wsTools("lead", caller, h, false), "ws_delete", {})).toEqual({
      text:
        "削除しました: aurora\n" +
        "次のエージェントは、変更が残っているので削除していません。残った変更を利用者に伝え、捨ててよいと答えたものだけ、名前と discard を渡して削除してください\n" +
        "stratus（通知の修正）: 未コミットの変更（?? a.log）、未 push のコミット 2 件、中の変更を確かめられないサブモジュール",
      isError: false,
    });
    expect(calls).toEqual([{ op: "delete", caller, name: undefined, discard: false }]);
  });

  test("discard は yes だけを受ける", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers();
    const tools = wsTools("lead", caller, h, false);
    expect(await callTool(tools, "ws_delete", { name: "aurora", discard: "no" })).toEqual({
      text: "入力が正しくありません: discard には yes だけを渡せます",
      isError: true,
    });
    expect(calls).toEqual([]);
    await callTool(tools, "ws_delete", { name: "aurora", discard: "yes" });
    expect(calls).toEqual([{ op: "delete", caller, name: agent.newName("aurora"), discard: true }]);
  });
});

describe("TestMsgForwardsToSocket", () => {
  test("MsgForwardsToSocket", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("agent", caller, h, false), "ws_msg", {
      to: "orchestrator",
      text: "終わりました",
    });
    expect(res).toEqual({ text: "orchestrator に送りました", isError: false });
    expect(calls).toEqual([{ op: "message", caller, to: agent.newName("orchestrator"), text: "終わりました" }]);
  });
});

// TestMsgQueuedReturnsNote は、受け付けたが溜まっただけのとき、エラーにせず補足の文を返すことを確かめる。
// エラーにすると、送り手が送り直して二重に届く。
describe("TestMsgQueuedReturnsNote", () => {
  const note =
    "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。";

  test("包まれた QueuedError も溜まっただけとみなす", async () => {
    // cause をたどる
    const wrapped = new Error("包んだ", { cause: new QueuedError() });
    const { h } = fakeHandlers({ messageError: wrapped });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_msg", {
        to: "aurora",
        text: "進み具合は?",
      });
      expect(res).toEqual({ text: note, isError: false });
      expect(warn).toHaveBeenCalledWith("ws_msg の宛先を起動できず、溜めました", expect.anything());
    } finally {
      warn.mockRestore();
    }
  });
});

describe("TestSpawnForwardsToSocket", () => {
  test("SpawnForwardsToSocket", async () => {
    const caller = agent.newID();
    const spawned = lsMember("aurora", "acme", "idle").agent;
    const { h, calls } = fakeHandlers({ spawned: { agent: spawned, note: undefined } });
    const tools = wsTools("lead", caller, h, false);
    const res = await callTool(tools, "ws_spawn", {
      repo: "/src/aurora",
      title: "ログインの修正",
      branch: "align-url",
      instruction: "ログインを直して",
    });
    expect(res.isError).toBe(false);
    expect(res.text).toContain("aurora");
    expect(calls).toEqual([
      {
        op: "spawn",
        caller,
        input: {
          repo: "/src/aurora",
          title: agent.newTitle("ログインの修正"),
          branch: branch.newName("align-url"),
          instruction: "ログインを直して",
          ...unasked,
        },
        review: false,
      },
    ]);
    // branch は任意の引数。省くと undefined のまま渡す
    const res2 = await callTool(tools, "ws_spawn", { repo: "stratus", title: "修正", instruction: "直して" });
    expect(res2.isError).toBe(false);
    expect(calls[1]).toEqual({
      op: "spawn",
      caller,
      input: { repo: "stratus", title: agent.newTitle("修正"), branch: undefined, instruction: "直して", ...unasked },
      review: false,
    });
  });

  test("承認を求めるリードの ws_spawn は、review を真で h.spawn に渡す", async () => {
    const caller = agent.newID();
    const spawned = lsMember("aurora", "acme", "idle").agent;
    const { h, calls } = fakeHandlers({ spawned: { agent: spawned, note: undefined } });
    const res = await callTool(wsTools("lead", caller, h, true), "ws_spawn", {
      repo: "aurora",
      title: "修正",
      instruction: "直して",
    });
    expect(res.isError).toBe(false);
    expect(calls).toEqual([
      {
        op: "spawn",
        caller,
        input: { repo: "aurora", title: agent.newTitle("修正"), branch: undefined, instruction: "直して", ...unasked },
        review: true,
      },
    ]);
  });
});

describe("ws_spawn の AI の指定", () => {
  const spawned = lsMember("aurora", "acme", "idle").agent;
  const args = { repo: "aurora", title: "修正", instruction: "直して" };

  test("渡した kind・ai・model・effort を読んで渡す。空は渡していないとみなす", async () => {
    const { h, calls } = fakeHandlers({ spawned: { agent: spawned, note: undefined } });
    const tools = wsTools("lead", agent.newID(), h, false);
    await callTool(tools, "ws_spawn", { ...args, kind: "design", ai: "openai", model: "gpt-5.5", effort: "high" });
    await callTool(tools, "ws_spawn", { ...args, kind: "", ai: "", model: "", effort: "" });
    expect(calls.map((c) => c.op === "spawn" && [c.input.kind, c.input.ai, c.input.model, c.input.effort])).toEqual([
      ["design", "openai", model.newID("gpt-5.5"), "high"],
      [undefined, undefined, undefined, undefined],
    ]);
  });

  test.each([
    [{ ai: "gemini" }, '入力が正しくありません: AI "gemini" が正しくありません'],
    [{ model: "opus" }, "入力が正しくありません: model は ai と一緒に渡してください"],
    [
      { kind: "調査" },
      '入力が正しくありません: 作業の種類 "調査" が正しくありません。選べるのは research、design、implementation、review です',
    ],
    [{ effort: "ultra" }, '入力が正しくありません: エフォート "ultra" が正しくありません'],
  ])("%j は作らずに断る", async (extra, text) => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_spawn", { ...args, ...extra });
    expect(res).toEqual({ text, isError: true });
    expect(calls).toEqual([]);
  });

  test("自動で選んだときだけ、2 行目に理由を返す", async () => {
    for (const [note, text] of [
      [undefined, "aurora"],
      ["自動で Claude を選びました（優先する AI）", "aurora\n自動で Claude を選びました（優先する AI）"],
    ] as const) {
      const { h } = fakeHandlers({ spawned: { agent: spawned, note } });
      const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_spawn", args);
      expect(res).toEqual({ text, isError: false });
    }
  });
});

// nimbusAdded は nimbus をタスクに足した(added が false なら、もうあった)結果。
function nimbusAdded(added: boolean): Added {
  return {
    checkout: {
      name: agent.newName("nimbus"),
      repo: repo.newPath(fspathtest.path("/r/a/nimbus")),
      repoDir: fspathtest.abs("/r/a/nimbus"),
      worktree: fspathtest.abs("/ws/alpha/tasks/fix-login/nimbus"),
      base: branch.newName("main"),
      branch: undefined,
    },
    added,
  };
}

describe("TestAddForwards", () => {
  test("base を省くと undefined、渡せばその名前で h.add に渡し、addedText を返す", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers({ added: nimbusAdded(true) });
    const tools = wsTools("lead", caller, h, false);
    const res = await callTool(tools, "ws_add", { repo: "nimbus" });
    expect(res).toEqual({ text: addedText(nimbusAdded(true)), isError: false });
    await callTool(tools, "ws_add", { repo: "nimbus", base: "develop" });
    expect(calls).toEqual([
      { op: "add", caller, input: { repo: "nimbus", base: undefined } },
      { op: "add", caller, input: { repo: "nimbus", base: branch.newName("develop") } },
    ]);
  });

  test("アプリが断ったら、その理由を道具のエラーにする", async () => {
    const { h } = fakeHandlers({ fail: new Error("デフォルトブランチが分かりません") });
    const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_add", { repo: "nimbus" });
    expect(res).toEqual({ text: "デフォルトブランチが分かりません", isError: true });
  });
});

describe("TestAddText", () => {
  const worktree = fspathtest.path("/ws/alpha/tasks/fix-login/nimbus");

  test("足した", () => {
    expect(addedText(nimbusAdded(true))).toBe(
      `nimbus を足しました（${fspathtest.path("/r/a/nimbus")}、デフォルトブランチ main）。worktree は ${worktree} にあります。`,
    );
  });

  test("もうあった", () => {
    expect(addedText(nimbusAdded(false))).toBe(
      `nimbus はもうこのタスクにあります（${fspathtest.path("/r/a/nimbus")}、デフォルトブランチ main）。worktree は ${worktree} にあります。`,
    );
  });
});

describe("TestBranchForwardsToSocket", () => {
  test("BranchForwardsToSocket", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers({ cut: branch.newName("align-url") });
    const res = await callTool(wsTools("agent", caller, h, false), "ws_branch", { name: "align-url" });
    expect(res).toEqual({ text: "ブランチ align-url を切りました。このブランチで作業してください", isError: false });
    expect(calls).toEqual([{ op: "branch", caller, name: branch.newName("align-url"), worktree: undefined }]);
  });

  test("リードは worktree を渡す", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("lead", caller, h, false), "ws_branch", {
      name: "align-url",
      worktree: "nimbus",
    });
    expect(res).toEqual({ text: "ブランチ align-url を切りました。このブランチで作業してください", isError: false });
    expect(calls).toEqual([
      {
        op: "branch",
        caller,
        name: branch.newName("align-url"),
        worktree: agent.newName("nimbus"),
      },
    ]);
  });
});

// ws_ls は一覧の文(membersText)を返す。
describe("TestLsReturnsAppText", () => {
  test("LsReturnsAppText", async () => {
    const ms = [lsMember("aurora", "acme", "working"), lsMember("warden-tf", "kukv", "idle")];
    const caller = agent.newID();
    const { h, calls } = fakeHandlers({ members: ms });
    const res = await callTool(wsTools("agent", caller, h, false), "ws_ls", {});
    expect(res).toEqual({ text: membersText(ms), isError: false });
    expect(calls).toEqual([{ op: "list", caller }]);
  });
});

describe("TestToolErrorFromApp", () => {
  test("ToolErrorFromApp", async () => {
    const { h } = fakeHandlers({ fail: new Error("エージェントは 5 体までです") });
    const tools = wsTools("lead", agent.newID(), h, false);
    for (const [name, args] of [
      ["ws_msg", { to: "aurora", text: "やって" }],
      ["ws_spawn", { repo: "aurora", title: "修正", instruction: "やって" }],
      ["ws_ls", {}],
    ] as const) {
      const res = await callTool(tools, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toContain("エージェントは 5 体までです");
    }
  });
});

// ハンドラーを呼ぶ前に入力を検証するところ。
describe("handle の検証", () => {
  test("ws_msg の宛先が名前として正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("agent", agent.newID(), h, false), "ws_msg", { to: "", text: "x" });
    expect(res.isError).toBe(true);
    expect(res.text).toStartWith("入力が正しくありません: ");
    expect(calls).toEqual([]);
  });

  test("ws_branch の名前が正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("agent", agent.newID(), h, false), "ws_branch", { name: "a b" });
    expect(res.isError).toBe(true);
    expect(res.text).toStartWith("入力が正しくありません: ");
    expect(calls).toEqual([]);
  });

  test("リードの ws_branch に worktree が無ければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_branch", { name: "x" });
    expect(res.isError).toBe(true);
    expect(res.text).toStartWith("入力が正しくありません: ");
    expect(calls).toEqual([]);
  });

  test("ws_spawn のブランチ名が正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_spawn", {
      repo: "r",
      title: "修正",
      branch: "a b",
      instruction: "x",
    });
    expect(res.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

test("ws_spawn の表示名が空なら、ハンドラーを呼ばずにエラー", async () => {
  const { h, calls } = fakeHandlers();
  const res = await callTool(wsTools("lead", agent.newID(), h, false), "ws_spawn", {
    repo: "r",
    title: " ",
    instruction: "x",
  });
  expect(res).toEqual({ text: "入力が正しくありません: エージェントの表示名が空です", isError: true });
  expect(calls).toEqual([]);
});

test("ws_ls は、表示名があれば載せる", () => {
  const m = lsMember("aurora", "acme", "idle");
  const titled = { ...m, agent: m.agent.with({ title: agent.newTitle("ログインの修正") }) };
  expect(membersText([titled])).toStartWith("aurora: 表示名「ログインの修正」、リポ ");
  expect(membersText([m])).toStartWith("aurora: リポ ");
});

// Review Focus 5: ws_* の処理には、そのセッションを起動したエージェントの ID が必ず渡る(閉包)。
describe("Review Focus", () => {
  test("2 つのセッションの道具を並べて呼んでも、それぞれの caller が渡る", async () => {
    const c1 = agent.newID();
    const c2 = agent.newID();
    const { h, calls } = fakeHandlers({ cut: branch.newName("x") });
    const t1 = wsTools("agent", c1, h, false);
    const t2 = wsTools("agent", c2, h, false);
    await Promise.all([
      callTool(t1, "ws_msg", { to: "orchestrator", text: "1 から" }),
      callTool(t2, "ws_msg", { to: "orchestrator", text: "2 から" }),
      callTool(t2, "ws_ls", {}),
      callTool(t1, "ws_branch", { name: "x" }),
    ]);
    const callerOf = (pred: (c: Call) => boolean) => calls.find(pred)?.caller;
    expect(callerOf((c) => c.op === "message" && c.text === "1 から")).toEqual(c1);
    expect(callerOf((c) => c.op === "message" && c.text === "2 から")).toEqual(c2);
    expect(callerOf((c) => c.op === "list")).toEqual(c2);
    expect(callerOf((c) => c.op === "branch")).toEqual(c1);
    expect(c1.equals(c2)).toBe(false);
  });
});
