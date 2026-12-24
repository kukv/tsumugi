import { describe, expect, test } from "bun:test";
import type { WsHandlers } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import * as repo from "../domain/repo/repo";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import { spec } from "./spec";

// Go の spec_test.go の soloTask。
function soloTask(): { tk: task.Task; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/login");
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000002"),
    agent.newName("tsumugi"),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/tsumugi")),
    fspathtest.abs("/ghq/github.com/kukv/tsumugi"),
    fspathtest.abs("/ws/alpha/tasks/feature-login/tsumugi"),
    branch.newName("feature/login"),
    branch.newName("main"),
  );
  return { tk: task.createSolo(task.parseID("0193f3a0-0000-7000-8000-000000000001"), ws, name, a), a };
}

// Go の spec_test.go の orchestratedTask。br-cluster と zitadel-tf を選んだタスクと、そのオーケストレーターとエージェント br-cluster。
// タスクには br-cluster の 2 体目(worktree br-cluster-2)もいる。
function orchestratedTask(): { tk: task.Task; o: agent.Agent; a: agent.Agent } {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/sso");
  const dir = task.dirFor(ws, name);
  const checkout = (owner: string, n: string, base: string): task.Checkout => ({
    name: agent.newName(n),
    repo: repo.newPath(fspathtest.path(`/ghq/github.com/${owner}/${n}`)),
    repoDir: fspathtest.abs(`/ghq/github.com/${owner}/${n}`),
    worktree: dir.join(n),
    base: branch.newName(base),
  });
  const cs = [checkout("kukv", "br-cluster", "main"), checkout("bright-room", "zitadel-tf", "develop")];
  const c0 = cs[0];
  if (c0 === undefined) throw new Error("checkout がありません");
  const o = agent.newOrchestrator(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), dir);
  const created = task.createOrchestrated(task.parseID("0193f3a0-0000-7000-8000-000000000001"), ws, name, o, cs);
  const a = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000004"),
    c0.name,
    c0.repo,
    c0.repoDir,
    c0.worktree,
    branch.newName("feature/sso"),
    c0.base,
  );
  const a2 = agent.newAgent(
    agent.parseID("0193f3a0-0000-7000-8000-000000000005"),
    agent.newName("br-cluster-2"),
    c0.repo,
    c0.repoDir,
    dir.join("br-cluster-2"),
    branch.newName("feature/sso-2"),
    c0.base,
  );
  return { tk: created.with({ agents: [a, a2] }), o, a };
}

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
    branch: unused,
  };
}

const plugin = () => fspathtest.abs("/support/claude-plugin");

function build(tk: task.Task, a: agent.Agent, callers: string[] = []): StartOptions {
  return spec(tk, a, { pluginDir: plugin(), handlers: () => handlers(callers) });
}

// 道具の名前の一覧。
const toolNames = (o: StartOptions): string[] => o.tools.map((t) => t.name);

// 道具 ws_ls を呼び、呼び出し元として渡された ID を返す。
async function lsCaller(o: StartOptions, callers: string[]): Promise<string | undefined> {
  const ls = o.tools.find((t) => t.name === "ws_ls");
  if (ls === undefined) throw new Error("ws_ls がありません");
  await ls.handle({});
  return callers.at(-1);
}

// Go は環境変数で WS_* と TSUMUGI_BIN を渡していた。TS では道具もガードもアプリの中で動くので、何も渡さない。
const noWsEnv = (o: StartOptions): void => {
  expect(o.env.filter((e) => e.startsWith("WS_") || e.startsWith("TSUMUGI_BIN="))).toEqual([]);
};

describe("TestSpec", () => {
  test("Spec", async () => {
    const { tk, a } = soloTask();
    const callers: string[] = [];
    const got = build(tk, a, callers);

    noWsEnv(got);
    expect(got.cwd.equals(a.worktree)).toBe(true);
    expect(got.pluginDir.equals(plugin())).toBe(true);
    // Go の GuardProbe の代わりに、担当の worktree とタスクのディレクトリをガードに渡す
    expect(got.guard.ok).toBe(true);
    if (got.guard.ok) {
      expect(got.guard.value.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"));
      expect(got.guard.value.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login"));
    }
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
    expect(got.permissionMode).toBe("default");
    // ガードはエージェントにしか掛けない
    expect(got.guard.ok).toBe(false);
    // worktree の名前はチェックアウトの順に、続けてエージェントの worktree(br-cluster は重ねない)
    expect(got.disallowedTools).toEqual([
      "Edit",
      "Write",
      "NotebookEdit",
      "Bash(git diff *--output*)",
      "Bash(git log *--output*)",
      "Bash(git show *--output*)",
      "Bash(git -C br-cluster diff *--output*)",
      "Bash(git -C br-cluster log *--output*)",
      "Bash(git -C br-cluster show *--output*)",
      "Bash(git -C zitadel-tf diff *--output*)",
      "Bash(git -C zitadel-tf log *--output*)",
      "Bash(git -C zitadel-tf show *--output*)",
      "Bash(git -C br-cluster-2 diff *--output*)",
      "Bash(git -C br-cluster-2 log *--output*)",
      "Bash(git -C br-cluster-2 show *--output*)",
    ]);
    // Go の先頭の mcp__plugin_tsumugi_ws__* は、アダプターが mcp__tsumugi__* を足すので入れない
    expect(got.allowedTools).toEqual([
      "Bash(git status *)",
      "Bash(git diff *)",
      "Bash(git log *)",
      "Bash(git show *)",
      "Bash(cat *)",
      "Bash(ls *)",
      "Bash(git -C br-cluster status *)",
      "Bash(git -C br-cluster diff *)",
      "Bash(git -C br-cluster log *)",
      "Bash(git -C br-cluster show *)",
      "Bash(git -C zitadel-tf status *)",
      "Bash(git -C zitadel-tf diff *)",
      "Bash(git -C zitadel-tf log *)",
      "Bash(git -C zitadel-tf show *)",
      "Bash(git -C br-cluster-2 status *)",
      "Bash(git -C br-cluster-2 diff *)",
      "Bash(git -C br-cluster-2 log *)",
      "Bash(git -C br-cluster-2 show *)",
    ]);
    noWsEnv(got);
    const want =
      "あなたはタスク『feature/sso』のオーケストレーターです。" +
      `リポは br-cluster（${fspathtest.path("/ghq/github.com/kukv/br-cluster")}、デフォルトブランチ main）、zitadel-tf（${fspathtest.path("/ghq/github.com/bright-room/zitadel-tf")}、デフォルトブランチ develop）で、それぞれ \`${fspathtest.path("/ws/alpha/tasks/feature-sso")}/<名前>\` にあります。` +
      "コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。" +
      "作業を始める前に `tsumugi:orchestrator` スキルを使ってください。";
    expect(got.systemPrompt).toBe(want);
    expect(toolNames(got)).toEqual(["ws_msg", "ws_ls", "ws_spawn"]);
    expect(await lsCaller(got, callers)).toBe(o.id.toString());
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
    expect(got.guard.ok).toBe(true);
    if (got.guard.ok) {
      expect(got.guard.value.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-sso/br-cluster"));
      expect(got.guard.value.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-sso"));
    }
    const want =
      `あなたはタスク『feature/sso』のエージェント br-cluster です。担当は worktree \`${fspathtest.path("/ws/alpha/tasks/feature-sso/br-cluster")}\` とブランチ \`feature/sso\` だけです。作業を始める前に \`tsumugi:agent-rules\` スキルを使ってください。` +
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

// 昇格したタスクの spec: オーケストレーターの許可に、ソロだったエージェントの worktree と足したリポが入り(重ならない)、
// ソロだったエージェントは、オーケストレーターのいるタスクのエージェントとして起動し直せる。
describe("TestSpecPromotedTask", () => {
  test("SpecPromotedTask", () => {
    const { tk: solo, a } = soloTask();
    const added: task.Checkout = {
      name: agent.newName("br-cluster"),
      repo: repo.newPath(fspathtest.path("/ghq/github.com/kukv/br-cluster")),
      repoDir: fspathtest.abs("/ghq/github.com/kukv/br-cluster"),
      worktree: solo.dir.join("br-cluster"),
      base: branch.newName("main"),
    };
    const o = agent.newOrchestrator(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), solo.dir);
    const tk = solo.promote(o, [added]);
    const count = (ss: readonly string[], v: string): number => ss.filter((s) => s === v).length;

    if (!tk.orchestrator.ok) throw new Error("オーケストレーターがいません");
    const got = build(tk, tk.orchestrator.value);
    for (const n of ["tsumugi", "br-cluster"]) {
      expect(count(got.allowedTools, `Bash(git -C ${n} status *)`)).toBe(1);
    }
    for (const p of got.allowedTools) {
      expect(count(got.allowedTools, p)).toBe(1);
    }
    // Go の WS_ROLE=orchestrator の代わりに、オーケストレーターの道具(ws_spawn)が渡ること
    expect(toolNames(got)).toContain("ws_spawn");
    noWsEnv(got);

    const first = tk.agents[0];
    if (first === undefined) throw new Error("エージェントがいません");
    const ag = build(tk, first);
    expect(ag.cwd.equals(a.worktree)).toBe(true);
    // Go の WS_ROLE=agent の代わりに、エージェントの道具(ws_branch)とガードが渡ること
    expect(toolNames(ag)).toEqual(["ws_msg", "ws_ls", "ws_branch"]);
    expect(ag.guard.ok).toBe(true);
    noWsEnv(ag);
    expect(ag.allowedTools).toEqual([]);
    // 昇格したタスクのエージェントには ws_msg を案内する
    expect(ag.systemPrompt).toContain("ws_msg");
  });
});
