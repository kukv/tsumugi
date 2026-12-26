import { describe, expect, test } from "bun:test";
import type { WsHandlers } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import { type AgentGuard, isLeadGuard, type LeadGuard } from "../domain/guard/guard";
import * as repo from "../domain/repo/repo";
import * as task from "../domain/task/task";
import * as fspathtest from "../fspathtest/fspathtest";
import { orchestratedTask, soloTask } from "./helpers.test";
import { spec } from "./spec";

// handlers は ws_ls を呼んだエージェントの ID を callers に残す偽のユースケース。ほかの道具は使わない。
function handlers(callers: string[]): WsHandlers {
  const unused = (): never => {
    throw new Error("使わない");
  };
  return {
    message: unused,
    list: async (caller) => {
      callers.push(caller.toString());
      return [];
    },
    spawn: unused,
    add: unused,
    branch: unused,
  };
}

const plugin = () => fspathtest.abs("/support/claude-plugin");

// tasks.find が返すタスク。省けば spec に渡したタスクを返す。
type Find = (id: task.ID, signal?: AbortSignal) => Promise<task.Task>;

function build(tk: task.Task, a: agent.Agent, callers: string[] = [], find?: Find): StartOptions {
  return spec(tk, a, {
    pluginDir: plugin(),
    handlers: () => handlers(callers),
    tasks: { find: find ?? (async () => tk) },
  });
}

// エージェントのガードの範囲を返す。無いかリードのものなら投げる。
function agentGuard(o: StartOptions): AgentGuard {
  if (!o.guard.ok || isLeadGuard(o.guard.value)) throw new Error("エージェントのガードがありません");
  return o.guard.value;
}

// リードのガードの範囲を返す。無いかエージェントのものなら投げる。
function leadGuard(o: StartOptions): LeadGuard {
  if (!o.guard.ok || !isLeadGuard(o.guard.value)) throw new Error("リードのガードがありません");
  return o.guard.value;
}

const strs = (ps: readonly { toString(): string }[]): string[] => ps.map((p) => p.toString());

// 道具の名前の一覧。
const toolNames = (o: StartOptions): string[] => o.tools.map((t) => t.name);

// 道具 ws_ls を呼び、呼び出し元として渡された ID を返す。
async function lsCaller(o: StartOptions, callers: string[]): Promise<string | undefined> {
  const ls = o.tools.find((t) => t.name === "ws_ls");
  if (ls === undefined) throw new Error("ws_ls がありません");
  await ls.handle({});
  return callers.at(-1);
}

// 道具もガードもアプリの中で動くので、環境変数は何も渡さない。
const noWsEnv = (o: StartOptions): void => {
  expect(o.env).toEqual([]);
};

describe("TestSpec", () => {
  test("Spec", async () => {
    const { tk, a } = soloTask();
    const callers: string[] = [];
    const got = build(tk, a, callers);

    noWsEnv(got);
    expect(got.cwd.equals(a.worktree)).toBe(true);
    expect(got.pluginDir.equals(plugin())).toBe(true);
    // 担当の worktree とタスクのディレクトリをガードに渡す
    const g = agentGuard(got);
    expect(g.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"));
    expect(g.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login"));
    // 名前がほかの値にも含まれるので、文の中の位置ごと確かめる
    for (const want of [
      "タスク『feature/login』",
      "エージェント tsumugi です",
      `worktree \`${fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")}\``,
      "ブランチ `feature/login`",
      "`tsumugi:agent-rules`",
    ]) {
      expect(got.systemPrompt).toContain(want);
    }
    // resume と model は Manager が入れる
    expect(got.resume.isZero()).toBe(true);
    expect(got.model).toBe("");
    // ws の道具の許可はアダプターが足すので、ここでは空
    expect(got.permissionMode).toBe("");
    expect(got.allowedTools).toEqual([]);
    expect(got.disallowedTools).toEqual([]);
    expect(toolNames(got)).toEqual(["ws_msg", "ws_ls", "ws_branch"]);
    expect(await lsCaller(got, callers)).toBe(a.id.toString());
  });
});

describe("TestSpecOrchestrator", () => {
  test("SpecOrchestrator", async () => {
    const { tk, o } = orchestratedTask();
    const callers: string[] = [];
    const got = build(tk, o, callers);

    expect(got.cwd.equals(tk.dir)).toBe(true);
    // 許可のモードと許可・拒否の一覧は渡さず、ガードで縛る(ws の道具の許可はアダプターが足す)
    expect(got.permissionMode).toBe("");
    expect(got.allowedTools).toEqual([]);
    expect(got.disallowedTools).toEqual([]);
    expect(leadGuard(got).taskDir.equals(tk.dir)).toBe(true);
    noWsEnv(got);
    const want =
      "あなたはタスク『feature/sso』のオーケストレーターです。" +
      `リポは aurora（${fspathtest.path("/ghq/github.com/kukv/aurora")}、デフォルトブランチ main）、warden-tf（${fspathtest.path("/ghq/github.com/acme/warden-tf")}、デフォルトブランチ develop）で、それぞれ \`${fspathtest.path("/ws/alpha/tasks/feature-sso")}/<名前>\` にあります。` +
      "リポは途中で `ws_add` で足せます。" +
      "コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。" +
      "作業を始める前に `tsumugi:orchestrator` スキルを使ってください。";
    expect(got.systemPrompt).toBe(want);
    expect(toolNames(got)).toEqual(["ws_msg", "ws_ls", "ws_spawn", "ws_add", "ws_branch"]);
    expect(await lsCaller(got, callers)).toBe(o.id.toString());
  });
});

// リポを選ばずに作ったタスクでは、空の一覧を並べず、ws_add を案内する。
describe("TestOrchestratorPromptNoRepos", () => {
  test("OrchestratorPromptNoRepos", () => {
    const { tk, o } = orchestratedTask();
    const got = build(tk.with({ checkouts: [], agents: [] }), o).systemPrompt;

    expect(got).toContain("リポはまだありません。要るリポは `ws_add` で足します。");
    expect(got).toContain("リポは途中で `ws_add` で足せます。");
    expect(got).not.toContain("リポは で");
  });
});

describe("TestSpecAgentInOrchestratedTask", () => {
  test("SpecAgentInOrchestratedTask", () => {
    const { tk, a } = orchestratedTask();
    const got = build(tk, a);

    expect(got.cwd.equals(a.worktree)).toBe(true);
    expect(got.permissionMode).toBe("");
    expect(got.disallowedTools).toEqual([]);
    expect(got.allowedTools).toEqual([]);
    noWsEnv(got);
    const g = agentGuard(got);
    expect(g.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-sso/aurora"));
    expect(g.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-sso"));
    const want =
      `あなたはタスク『feature/sso』のエージェント aurora です。担当は worktree \`${fspathtest.path("/ws/alpha/tasks/feature-sso/aurora")}\` とブランチ \`feature/sso\` だけです。作業を始める前に \`tsumugi:agent-rules\` スキルを使ってください。` +
      "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。";
    expect(got.systemPrompt).toBe(want);
  });
});

describe("TestSpecSoloUnchanged", () => {
  test("SpecSoloUnchanged", () => {
    const { tk, a } = soloTask();
    const want = `あなたはタスク『feature/login』のエージェント tsumugi です。担当は worktree \`${fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")}\` とブランチ \`feature/login\` だけです。作業を始める前に \`tsumugi:agent-rules\` スキルを使ってください。`;
    // ソロには ws_msg を案内しない
    expect(build(tk, a).systemPrompt).toBe(want);
  });
});

// ブランチを切る前のエージェントには、ブランチ名の代わりに ws_branch を案内する。
describe("TestSpecSoloWithoutBranch", () => {
  test("SpecSoloWithoutBranch", () => {
    const solo = soloTask();
    const a = solo.a.with({ branch: branch.zeroName });
    const tk = solo.tk.with({ agents: [a] });
    let want = `あなたはタスク『feature/login』のエージェント tsumugi です。担当は worktree \`${fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")}\` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて \`ws_branch\` を呼んでください。作業を始める前に \`tsumugi:agent-rules\` スキルを使ってください。`;
    expect(build(tk, a).systemPrompt).toBe(want);

    // 切る前に昇格したら、報告の送り方も足す
    const promoted = tk.promote(agent.newOrchestrator(agent.newID(), tk.dir), []);
    want += "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。";
    expect(build(promoted, a).systemPrompt).toBe(want);
  });
});

// 昇格したタスクの spec: リードの範囲に、ソロだったエージェントの worktree と足したリポが入り、
// ソロだったエージェントは、オーケストレーターのいるタスクのエージェントとして起動し直せる。
describe("TestSpecPromotedTask", () => {
  test("SpecPromotedTask", async () => {
    const { tk: solo, a } = soloTask();
    const added: task.Checkout = {
      name: agent.newName("aurora"),
      repo: repo.newPath(fspathtest.path("/ghq/github.com/kukv/aurora")),
      repoDir: fspathtest.abs("/ghq/github.com/kukv/aurora"),
      worktree: solo.dir.join("aurora"),
      base: branch.newName("main"),
      branch: branch.zeroName,
    };
    const o = agent.newOrchestrator(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), solo.dir);
    const tk = solo.promote(o, [added]);

    if (!tk.orchestrator.ok) throw new Error("オーケストレーターがいません");
    const got = build(tk, tk.orchestrator.value);
    // 足したリポはリードの worktree、ソロだったエージェントの worktree はシニアの worktree になる
    const w = await leadGuard(got).current();
    expect(strs(w.own)).toEqual([fspathtest.path("/ws/alpha/tasks/feature-login/aurora")]);
    expect(strs(w.seniors)).toEqual([fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")]);
    // オーケストレーターの道具(ws_spawn)が渡ること
    expect(toolNames(got)).toContain("ws_spawn");
    noWsEnv(got);

    const first = tk.agents[0];
    if (first === undefined) throw new Error("エージェントがいません");
    const callers: string[] = [];
    const ag = build(tk, first, callers);
    expect(ag.cwd.equals(a.worktree)).toBe(true);
    // エージェントの道具(ws_branch)とガードが渡ること
    expect(toolNames(ag)).toEqual(["ws_msg", "ws_ls", "ws_branch"]);
    const g = agentGuard(ag);
    expect(g.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"));
    expect(g.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login"));
    // 道具の呼び出し元は、ソロだったエージェントのまま
    expect(await lsCaller(ag, callers)).toBe(a.id.toString());
    noWsEnv(ag);
    expect(ag.allowedTools).toEqual([]);
    // 昇格したタスクのエージェントには ws_msg を案内する
    expect(ag.systemPrompt).toContain("ws_msg");
  });
});

// リードの範囲は、呼ばれるたびにタスクを引き直して決める。
describe("TestSpecLeadCurrent", () => {
  test("SpecLeadCurrent", async () => {
    const { tk, o } = orchestratedTask();
    const found: { id: string; signal: AbortSignal | undefined }[] = [];
    let now = tk;
    const got = build(tk, o, [], async (id, signal) => {
      found.push({ id: id.toString(), signal });
      return now;
    });
    const g = leadGuard(got);
    const dir = (n: string) => fspathtest.path(`/ws/alpha/tasks/feature-sso/${n}`);

    // aurora はシニアが使っているので、リードの worktree は warden-tf だけ
    const ac = new AbortController();
    const first = await g.current(ac.signal);
    expect(strs(first.own)).toEqual([dir("warden-tf")]);
    expect(strs(first.seniors)).toEqual([dir("aurora"), dir("aurora-2")]);
    expect(found).toEqual([{ id: tk.id.toString(), signal: ac.signal }]);

    // シニアがいなくなれば、チェックアウトは全部リードの worktree になる
    now = tk.with({ agents: [] });
    const second = await g.current();
    expect(strs(second.own)).toEqual([dir("aurora"), dir("warden-tf")]);
    expect(strs(second.seniors)).toEqual([]);
    expect(found).toHaveLength(2);
  });

  test("タスクを引けなければ投げる", async () => {
    const { tk, o } = orchestratedTask();
    const boom = new Error("boom");
    const g = leadGuard(
      build(tk, o, [], async () => {
        throw boom;
      }),
    );
    await expect(g.current()).rejects.toBe(boom);
  });
});
