import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import * as fspathtest from "../../fspathtest/fspathtest";
import type { ToolResult, ToolSpec } from "../session/cli";
import { QueuedError } from "../session/errors";
import { type Member, membersText, type SpawnInput, type WsHandlers, wsTools } from "./tools";

// 偽の WsHandlers に届いた呼び出し(Go の fakeApp の reqs に当たる)。
type Call =
  | { op: "message"; caller: agent.ID; to: agent.Name; text: string }
  | { op: "list"; caller: agent.ID }
  | { op: "spawn"; caller: agent.ID; input: SpawnInput }
  | { op: "branch"; caller: agent.ID; name: branch.Name };

// fakeHandlers は届いた呼び出しを記録し、決めた結果を返す。fail を渡すと全部その値で投げる。
function fakeHandlers(
  res: { spawned?: agent.Agent; cut?: branch.Name; members?: Member[]; messageError?: unknown; fail?: unknown } = {},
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
    async spawn(caller, input) {
      calls.push({ op: "spawn", caller, input });
      if (res.fail !== undefined) throw res.fail;
      if (res.spawned === undefined) throw new Error("spawned が無い");
      return res.spawned;
    },
    async branch(caller, name) {
      calls.push({ op: "branch", caller, name });
      if (res.fail !== undefined) throw res.fail;
      return res.cut ?? name;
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

// テストの ws_ls に載せるエージェント 1 体(Go の lsMember)。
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
  );
  return { agent: a, status: st };
}

describe("TestToolsByRole", () => {
  const cases: [agent.Role, string[]][] = [
    [agent.roleAgent, ["ws_branch", "ws_ls", "ws_msg"]],
    [agent.roleOrchestrator, ["ws_ls", "ws_msg", "ws_spawn"]],
  ];
  // Go の "" の行(WS_ROLE が無い)は訳さない: 役割は agent.Role で、どちらかに決まっている
  for (const [role, want] of cases) {
    test(role, () => {
      const tools = wsTools(role, agent.newID(), fakeHandlers().h);
      expect(tools.map((t) => t.name).sort()).toEqual(want);
      const props: Record<string, string[]> = {};
      for (const t of tools) {
        expect(t.description).not.toBe("");
        props[t.name] = Object.keys(t.input).sort();
        for (const [k, v] of Object.entries(t.input)) {
          expect(v.description, `${t.name}.${k}`).not.toBe("");
        }
      }
      // timeline.Build は ws_msg の入力の to と text を読むので、引数の名前は変えられない
      expect(props["ws_msg"]).toEqual(["text", "to"]);
      expect(props["ws_ls"]).toEqual([]);
      if (props["ws_spawn"] !== undefined) {
        expect(props["ws_spawn"]).toEqual(["branch", "instruction", "repo"]);
        const spawn = find(tools, "ws_spawn").input;
        const optional = [spawn["repo"]?.optional, spawn["branch"]?.optional, spawn["instruction"]?.optional];
        expect(optional).toEqual([false, true, false]);
      }
      if (props["ws_branch"] !== undefined) {
        expect(props["ws_branch"]).toEqual(["name"]);
        // ws_branch の必須の引数は name
        expect(find(tools, "ws_branch").input["name"]?.optional).toBe(false);
      }
    });
  }

  test("説明は Go の internal/mcp/server.go のまま", () => {
    const all = [
      ...wsTools(agent.roleAgent, agent.newID(), fakeHandlers().h),
      ...wsTools(agent.roleOrchestrator, agent.newID(), fakeHandlers().h),
    ];
    expect(find(all, "ws_msg").description).toBe(
      "同じタスクの相手にメッセージを送る。宛先は orchestrator かエージェント名。アプリが受け付けた時点で返り、相手が読むのは待たない。返事は相手からのメッセージとして後で届く。",
    );
    expect(find(all, "ws_msg").input).toEqual({
      to: { description: "宛先。orchestrator か、同じタスクのエージェント名", optional: false },
      text: { description: "送る本文", optional: false },
    });
    expect(find(all, "ws_ls").description).toBe(
      "同じタスクのエージェント(オーケストレーターは含めない)の名前、リポ、ブランチ、状態を一覧する。",
    );
    expect(find(all, "ws_spawn").description).toBe(
      "タスクのリポにエージェントを 1 体作り、最初の指示を渡す。worktree とブランチを作ってエージェントを起動し、最初の指示を渡すまで待ってから、新しいエージェントの名前を返す(エージェントの返事は待たない)。呼ぶたびに新しいエージェントを作る(同じリポでも 2 体目になる)ので、作ったエージェントへの続きの指示は ws_msg で送り、ws_spawn で作り直さない。",
    );
    expect(find(all, "ws_spawn").input).toEqual({
      repo: { description: "作業するリポ。タスクで選んだリポの名前か、本体の絶対パス", optional: false },
      branch: {
        description:
          "ブランチ名。このタスクで最初に ws_spawn するときは必ず渡す。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクの全リポで同じ名前を使うので、2 回目からは省ける",
        optional: true,
      },
      instruction: { description: "エージェントに渡す最初の指示", optional: false },
    });
    expect(find(all, "ws_branch").description).toBe(
      "担当の worktree にブランチを切り、そこへ移る。コードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない",
    );
    expect(find(all, "ws_branch").input).toEqual({
      name: {
        description:
          "ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う",
        optional: false,
      },
    });
  });
});

describe("TestMsgForwardsToSocket", () => {
  test("MsgForwardsToSocket", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools(agent.roleAgent, caller, h), "ws_msg", { to: "orchestrator", text: "終わりました" });
    expect(res).toEqual({ text: "orchestrator に送りました", isError: false });
    expect(calls).toEqual([{ op: "message", caller, to: agent.newName("orchestrator"), text: "終わりました" }]);
  });
});

// TestMsgQueuedReturnsNote は、受け付けたが溜まっただけのとき、エラーにせず補足の文を返すことを確かめる。
// エラーにすると、送り手が送り直して二重に届く。
describe("TestMsgQueuedReturnsNote", () => {
  const note = "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。";

  test("MsgQueuedReturnsNote", async () => {
    const { h } = fakeHandlers({ messageError: new QueuedError({ cause: new Error("起動できません") }) });
    const res = await callTool(wsTools(agent.roleOrchestrator, agent.newID(), h), "ws_msg", {
      to: "br-cluster",
      text: "進み具合は?",
    });
    expect(res).toEqual({ text: note, isError: false });
  });

  test("包まれた QueuedError も溜まっただけとみなす", async () => {
    // Go の errors.Is と同じく cause をたどる
    const wrapped = new Error("包んだ", { cause: new QueuedError() });
    const { h } = fakeHandlers({ messageError: wrapped });
    const res = await callTool(wsTools(agent.roleOrchestrator, agent.newID(), h), "ws_msg", {
      to: "br-cluster",
      text: "進み具合は?",
    });
    expect(res).toEqual({ text: note, isError: false });
  });
});

describe("TestSpawnForwardsToSocket", () => {
  test("SpawnForwardsToSocket", async () => {
    const caller = agent.newID();
    const spawned = lsMember("br-cluster", "bright-room", agent.statusIdle).agent;
    const { h, calls } = fakeHandlers({ spawned });
    const tools = wsTools(agent.roleOrchestrator, caller, h);
    const res = await callTool(tools, "ws_spawn", {
      repo: "/src/br-cluster",
      branch: "align-url",
      instruction: "ログインを直して",
    });
    expect(res.isError).toBe(false);
    expect(res.text).toContain("br-cluster");
    expect(calls).toEqual([
      {
        op: "spawn",
        caller,
        input: { repo: "/src/br-cluster", branch: branch.newName("align-url"), instruction: "ログインを直して" },
      },
    ]);
    // branch は任意の引数。省くとゼロ値のまま渡す
    const res2 = await callTool(tools, "ws_spawn", { repo: "structure", instruction: "直して" });
    expect(res2.isError).toBe(false);
    expect(calls[1]).toEqual({
      op: "spawn",
      caller,
      input: { repo: "structure", branch: branch.zeroName, instruction: "直して" },
    });
  });
});

describe("TestBranchForwardsToSocket", () => {
  test("BranchForwardsToSocket", async () => {
    const caller = agent.newID();
    const { h, calls } = fakeHandlers({ cut: branch.newName("align-url") });
    const res = await callTool(wsTools(agent.roleAgent, caller, h), "ws_branch", { name: "align-url" });
    expect(res).toEqual({ text: "ブランチ align-url を切りました。このブランチで作業してください", isError: false });
    expect(calls).toEqual([{ op: "branch", caller, name: branch.newName("align-url") }]);
  });
});

// アプリが断ったら、その理由をツールのエラーにする(切れたと伝えない)。
describe("TestBranchErrorFromApp", () => {
  test("BranchErrorFromApp", async () => {
    const { h } = fakeHandlers({ fail: new Error("もうブランチ x にいます") });
    const res = await callTool(wsTools(agent.roleAgent, agent.newID(), h), "ws_branch", { name: "align-url" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("もうブランチ x にいます");
  });
});

// ws_ls は、エージェントからでもオーケストレーターからでも、一覧の文(membersText)を返す。
describe("TestLsReturnsAppText", () => {
  for (const role of [agent.roleAgent, agent.roleOrchestrator]) {
    for (const ms of [
      [lsMember("br-cluster", "bright-room", agent.statusWorking), lsMember("zitadel-tf", "kukv", agent.statusIdle)],
      [],
    ]) {
      test(`${role} ${ms.length} 体`, async () => {
        const caller = agent.newID();
        const { h, calls } = fakeHandlers({ members: ms });
        const res = await callTool(wsTools(role, caller, h), "ws_ls", {});
        expect(res).toEqual({ text: membersText(ms), isError: false });
        expect(calls).toEqual([{ op: "list", caller }]);
      });
    }
  }
});

describe("TestToolErrorFromApp", () => {
  test("ToolErrorFromApp", async () => {
    const { h } = fakeHandlers({ fail: new Error("エージェントは 5 体までです") });
    const tools = wsTools(agent.roleOrchestrator, agent.newID(), h);
    for (const [name, args] of [
      ["ws_msg", { to: "br-cluster", text: "やって" }],
      ["ws_spawn", { repo: "br-cluster", instruction: "やって" }],
      ["ws_ls", {}],
    ] as const) {
      const res = await callTool(tools, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toContain("エージェントは 5 体までです");
    }
  });
});

describe("TestMembersText", () => {
  test("MembersText", () => {
    const br = lsMember("br-cluster", "kukv", agent.statusWorking);
    const zt = lsMember("zitadel-tf", "kukv", agent.statusIdle);
    const app = lsMember("app", "kukv", agent.statusIdle);
    const noBranch: Member = { agent: app.agent.with({ branch: branch.zeroName }), status: agent.statusIdle };
    expect(membersText([br, zt, noBranch])).toBe(
      `br-cluster: リポ ${fspathtest.path("/ghq/github.com/kukv/br-cluster")}、ブランチ fix-login、状態 working\n` +
        `zitadel-tf: リポ ${fspathtest.path("/ghq/github.com/kukv/zitadel-tf")}、ブランチ fix-login、状態 idle\n` +
        `app: リポ ${fspathtest.path("/ghq/github.com/kukv/app")}、ブランチなし、状態 idle`,
    );
    // 0 体
    expect(membersText([])).toBe("エージェントはいません");
  });
});

// Go の wsapi の handle が、ハンドラーを呼ぶ前に入力を検証していたところ。
describe("handle の検証", () => {
  test("ws_msg の宛先が名前として正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools(agent.roleAgent, agent.newID(), h), "ws_msg", { to: "", text: "x" });
    expect(res.isError).toBe(true);
    expect(res.text).toStartWith("入力が正しくありません: ");
    expect(calls).toEqual([]);
  });

  test("ws_branch の名前が正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools(agent.roleAgent, agent.newID(), h), "ws_branch", { name: "a b" });
    expect(res.isError).toBe(true);
    expect(res.text).toStartWith("入力が正しくありません: ");
    expect(calls).toEqual([]);
  });

  test("ws_spawn のブランチ名が正しくなければ、ハンドラーを呼ばずにエラー", async () => {
    const { h, calls } = fakeHandlers();
    const res = await callTool(wsTools(agent.roleOrchestrator, agent.newID(), h), "ws_spawn", {
      repo: "r",
      branch: "a b",
      instruction: "x",
    });
    expect(res.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

// Review Focus 5: ws_* の処理には、そのセッションを起動したエージェントの ID が必ず渡る(閉包)。
describe("Review Focus", () => {
  test("2 つのセッションの道具を並べて呼んでも、それぞれの caller が渡る", async () => {
    const c1 = agent.newID();
    const c2 = agent.newID();
    const { h, calls } = fakeHandlers({ cut: branch.newName("x") });
    const t1 = wsTools(agent.roleAgent, c1, h);
    const t2 = wsTools(agent.roleAgent, c2, h);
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
