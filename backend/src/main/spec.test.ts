import { describe, expect, spyOn, test } from "bun:test";
import type { ExecHandlers } from "../app/exec/tools";
import type { WsHandlers } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import { NotFoundError } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import type { AgentGuard, LeadGuard } from "../domain/guard/guard";
import * as model from "../domain/model/model";
import * as repo from "../domain/repo/repo";
import * as sandbox from "../domain/sandbox/sandbox";
import * as task from "../domain/task/task";
import * as policy from "../domain/workspace/policy";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import { leadTask, soloTask } from "./helpers.test";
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
    submitSpec: unused,
    approve: unused,
    close: unused,
    reopen: unused,
    delete: unused,
  };
}

const plugin = () => fspathtest.abs("/support/claude-plugin");
const codexPlugin = () => fspathtest.abs("/support/codex-plugin");

// tasks.find が返すタスク。省けば spec に渡したタスクを返す。
type Find = (id: task.ID, signal?: AbortSignal) => Promise<task.Task>;

// policies.read。省けば中身の空の方針ファイルを返す(何も足さない)。
type ReadPolicy = (dir: fspath.Abs, signal?: AbortSignal) => Promise<string | undefined>;

// workspaces.find。省けばタスクのワークスペースを返す。
type FindWorkspace = (name: workspace.Name, signal?: AbortSignal) => Promise<workspace.Workspace>;

// gitDirs.of。省けば fakeGitDirs を返す。
type GitDirsOf = (worktree: fspath.Abs, signal?: AbortSignal) => Promise<sandbox.GitDirs>;

// 偽の git の置き場。worktree ごとに別の場所を返す。
const fakeGitDirs = (worktree: fspath.Abs): sandbox.GitDirs => ({
  gitDir: fspathtest.abs("/git/worktrees").join(worktree.base()),
  commonDir: fspathtest.abs("/git").join(worktree.base()),
});

const copies = fspathtest.abs("/support/config-roots");
const copyDir = (id: agent.ID) => copies.join(id.toString());

// build の省ける指定。review は、タスクのワークスペースが spec の承認を求めるか(省けば求めない)。
// sandbox は、ワークスペースがサンドボックスを使うか(省けば使う)。signal は spec に渡す。
type Opts = {
  callers?: string[];
  find?: Find;
  review?: boolean;
  sandbox?: boolean;
  gitDirs?: GitDirsOf;
  read?: ReadPolicy;
  findWorkspace?: FindWorkspace;
  hasExec?: boolean; // ws_exec を渡せる OS か(省けば渡せる)
  exec?: ExecHandlers["exec"];
  signal?: AbortSignal;
};

const unused = async (): Promise<never> => {
  throw new Error("呼ばれないはずです");
};

const wsDir = () => fspathtest.abs("/ws/alpha");

// 守るフォルダ。自分の鍵の置き場所と、もう片方のアプリのもの。
const secrets = (): [fspath.Abs, fspath.Abs] => [
  fspathtest.abs("/support/remote"),
  fspathtest.abs("/support-dev/remote"),
];

function build(tk: task.Task, a: agent.Member, o: Opts = {}): Promise<StartOptions> {
  const tasks = o.find ?? (async () => tk);
  const findWorkspace: FindWorkspace =
    o.findWorkspace ??
    (async (name) => {
      if (!name.equals(tk.workspace)) throw new Error("知らないワークスペースです");
      return workspace.open(name, wsDir(), [], o.review ?? false, o.sandbox ?? true);
    });
  return spec(
    tk,
    a,
    {
      pluginDirs: { claude: plugin(), openai: codexPlugin() },
      secrets: secrets(),
      handlers: () => handlers(o.callers ?? []),
      launches: { launch: unused, list: unused, stop: unused },
      execs: o.hasExec === false ? undefined : { exec: o.exec ?? unused },
      tasks: { find: tasks },
      workspaces: { find: findWorkspace },
      policies: { read: o.read ?? (async () => "") },
      attachments: { dir: (id) => fspathtest.abs("/support/attachments").join(id.toString()) },
      configRoots: { root: copies, dir: copyDir },
      gitDirs: { of: o.gitDirs ?? (async (wt) => fakeGitDirs(wt)) },
    },
    o.signal,
  );
}

// エージェントのガードの範囲を返す。無いかリードのものなら投げる。
function agentGuard(o: StartOptions): AgentGuard {
  if (o.guard === undefined || o.guard.kind !== "agent") throw new Error("エージェントのガードがありません");
  return o.guard;
}

// リードのガードの範囲を返す。無いかエージェントのものなら投げる。
function leadGuard(o: StartOptions): LeadGuard {
  if (o.guard === undefined || o.guard.kind !== "lead") throw new Error("リードのガードがありません");
  return o.guard;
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

// 道具もガードもアプリの中で動くので、エージェントには環境変数を何も渡さない。
const noWsEnv = (o: StartOptions): void => {
  expect(o.env).toEqual([]);
};

// サンドボックスを使うリードには、Bash の作業場所を毎回戻させる変数だけを渡す。
const onlyKeepCwd = (o: StartOptions): void => {
  expect(o.env).toEqual(["CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1"]);
};

describe("TestSpec", () => {
  test("Spec", async () => {
    const { tk, a } = soloTask();
    const callers: string[] = [];
    const got = await build(tk, a, { callers });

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
      // ソロのまま残ったタスクでも、リードがいる前提で案内する(次の起動でリード付きに移る)
      "宛先 `lead`",
    ]) {
      expect(got.systemPrompt).toContain(want);
    }
    // resume は Manager が入れる。モデルとエフォートは自分の選択
    expect(got.resume).toBeUndefined();
    expect(got.choice).toEqual(a.choice);
    // 設定は自分の写しから読む。確認なしで読めるのは、自分の会話の添付と、写しの 3 つのフォルダだけ
    expect(got.configRoot).toEqual(copyDir(a.id));
    expect(strs(got.readable)).toEqual([
      fspathtest.path(`/support/attachments/${a.id.toString()}`),
      ...["skills", "commands", "agents"].map((n) =>
        fspathtest.path(`/support/config-roots/${a.id.toString()}/.claude/${n}`),
      ),
    ]);
    // ws の道具の許可はアダプターが足すので、ここでは空
    expect(got.permissionMode).toBe("");
    expect(got.allowedTools).toEqual([]);
    expect(got.disallowedTools).toEqual([]);
    expect(strs(got.hidden)).toEqual(strs(secrets()));
    expect(toolNames(got)).toEqual(["ws_msg", "ws_ls", "ws_branch", "ws_launch", "ws_launches", "ws_launch_stop"]);
    expect(await lsCaller(got, callers)).toBe(a.id.toString());
  });
});

describe("TestSpecLead", () => {
  test("SpecLead", async () => {
    const { tk, o } = leadTask();
    const callers: string[] = [];
    const got = await build(tk, o, { callers });

    expect(got.cwd.equals(tk.dir)).toBe(true);
    expect(got.configRoot).toBeUndefined();
    expect(strs(got.readable)).toEqual([fspathtest.path(`/support/attachments/${o.id.toString()}`)]);
    // 許可のモードと許可・拒否の一覧は渡さず、ガードで縛る(ws の道具の許可はアダプターが足す)
    expect(got.permissionMode).toBe("");
    expect(got.allowedTools).toEqual([]);
    expect(got.disallowedTools).toEqual([]);
    expect(strs(got.hidden)).toEqual(strs(secrets()));
    expect(leadGuard(got).taskDir.equals(tk.dir)).toBe(true);
    onlyKeepCwd(got);
    const want =
      "あなたはタスク『feature/sso』のリードです。" +
      `リポは aurora（${fspathtest.path("/ghq/github.com/kukv/aurora")}、デフォルトブランチ main）、warden-tf（${fspathtest.path("/ghq/github.com/acme/warden-tf")}、デフォルトブランチ develop）で、それぞれ \`${fspathtest.path("/ws/alpha/tasks/feature-sso")}/<名前>\` にあります。` +
      "リポは途中で `ws_add` で足せます。" +
      "直してよいのは、どのエージェントにも渡していない worktree だけです。直す前に `ws_branch` でブランチを切ってください。" +
      "エージェントは `ws_spawn` で作って指示し、`ws_msg` でやり取りします。" +
      "作業を始める前に `tsumugi:lead` スキルを使ってください。" +
      "\n\n## 必ず守ること\n" +
      "- エージェントの報告は、利用者に転送せず、まず自分で判断してください。自分で決められることは決めて、エージェントに指示してください。\n" +
      "- 利用者に詳しく伝えるのは、利用者の判断か作業が要るとき、頼まれたことが終わったか進められなくなったとき、前に伝えたことが変わったか間違っていたときだけです。それ以外は 1 行で終えてください。聞かれたことには、いつでも答えてください。\n" +
      "- 利用者に伝え済みのこと、利用者がエージェントとの会話で知っていること、返事を待っている質問は、繰り返さないでください。\n" +
      "- 利用者が決めた優先順位や範囲は、利用者に聞かずに変えないでください。";
    expect(got.systemPrompt).toBe(want);
    expect(toolNames(got)).toEqual([
      "ws_msg",
      "ws_ls",
      "ws_spawn",
      "ws_add",
      "ws_branch",
      "ws_close",
      "ws_reopen",
      "ws_delete",
      "ws_launch",
      "ws_launches",
      "ws_launch_stop",
    ]);
    expect(await lsCaller(got, callers)).toBe(o.id.toString());
  });
});

// Codex には、Codex のスキルの呼び名と置き場所を渡し、Claude Code だけのもの(設定の写し、環境変数)を渡さない。
describe("Codex", () => {
  const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
  const env = () => {
    const { tk, o, a } = leadTask();
    return { tk, lead: o.withChoice(openai), a: a.withChoice(openai) };
  };
  const call = (got: StartOptions, name: string) => got.tools.find((t) => t.name === name)?.handle({});
  const refused = {
    text: "このワークスペースでは spec の承認は要りません。そのまま進めてください",
    isError: true,
  };

  test("エージェント", async () => {
    const { tk, a } = env();
    const got = await build(tk, a);
    expect(got.pluginDir).toEqual(codexPlugin());
    expect(got.systemPrompt).toContain("`$agent-rules` スキル");
    expect(got.systemPrompt).not.toContain("tsumugi:");
    expect(got.configRoot).toBeUndefined();
    expect(strs(got.readable)).toEqual([fspathtest.path(`/support/attachments/${a.id.toString()}`)]);
    // 写しの git の置き場は引かないが、全員の写しの置き場所は塞ぐ
    expect(strs(got.sandbox?.denyWrite ?? [])).toContain(copies.toString());
    expect(strs(got.sandbox?.denyWrite ?? [])).not.toContain(fakeGitDirs(copyDir(a.id)).gitDir.toString());
  });

  test("リード", async () => {
    const { tk, lead } = env();
    const got = await build(tk, lead);
    expect(got.pluginDir).toEqual(codexPlugin());
    expect(got.systemPrompt).toContain("`$lead` スキル");
    expect(got.systemPrompt).not.toContain("tsumugi:");
    expect(got.env).toEqual([]);
  });

  test("リポの AGENTS.md は読み込まれないので、リードにもエージェントにも自分で読むよう伝える", async () => {
    const { tk, lead, a } = env();
    for (const m of [lead, a]) {
      expect((await build(tk, m)).systemPrompt).toContain("`AGENTS.md` があれば、読んで従ってください。");
    }
  });

  test("承認の要らないワークスペースでも承認の道具を渡し、使わないよう伝え、呼ばれたら断る", async () => {
    const { tk, lead, a } = env();
    for (const [m, name] of [
      [a, "ws_spec"],
      [lead, "ws_approve"],
    ] as const) {
      const off = await build(tk, m, { review: false });
      expect(off.systemPrompt).toContain(`spec の承認は要らないので、\`${name}\` は使わないでください。`);
      expect(await call(off, name)).toEqual(refused);
      const on = await build(tk, m, { review: true });
      expect(on.systemPrompt).not.toContain("使わないでください");
      expect(await call(on, name)).not.toEqual(refused);
      // 会話の途中で設定が変わっても、始めに渡した道具と同じになる
      expect(toolNames(on)).toEqual(toolNames(off));
    }
  });
});

// 外で動かす道具は Codex にだけ渡す。会話の途中で変えられないので、サンドボックスを使わないときも渡し、呼ばれたら断る。
describe("ws_exec", () => {
  const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
  const env = () => {
    const { tk, o, a } = leadTask();
    return { tk, lead: o.withChoice(openai), a: a.withChoice(openai), claude: [o, a] };
  };
  const tool = (o: StartOptions) => o.tools.find((t) => t.name === "ws_exec");

  test("Claude には渡さず、指示にも書かない", async () => {
    const { tk, claude } = env();
    for (const m of claude) {
      const got = await build(tk, m);
      expect(tool(got)).toBeUndefined();
      expect(got.systemPrompt).not.toContain("ws_exec");
    }
  });

  test("サンドボックスの無い OS では渡さない", async () => {
    const { tk, a } = env();
    const got = await build(tk, a, { hasExec: false });
    expect(tool(got)).toBeUndefined();
    expect(got.systemPrompt).not.toContain("ws_exec");
  });

  test("呼び出し元と、そのセッションのガードの範囲で動かす", async () => {
    const { tk, lead, a } = env();
    for (const m of [lead, a]) {
      const calls: unknown[] = [];
      const got = await build(tk, m, {
        exec: async (caller, input, scope) => {
          calls.push([caller, input.command.args, scope]);
          return { exitCode: 0, output: "ok", isCut: false };
        },
      });
      expect(got.systemPrompt).toContain("`ws_exec`");
      expect(await tool(got)?.handle({ command: "docker ps" })).toEqual({ text: "終了コード: 0\nok", isError: false });
      expect(calls).toEqual([[m.id, ["docker", "ps"], got.guard]]);
    }
  });

  test("サンドボックスを使わないワークスペースでは、呼ばれたら断る", async () => {
    const { tk, a } = env();
    const got = await build(tk, a, { sandbox: false });
    expect(got.systemPrompt).not.toContain("ws_exec");
    expect(await tool(got)?.handle({ command: "docker ps" })).toEqual({
      text: "このワークスペースではサンドボックスを使っていません。シェルで実行してください",
      isError: true,
    });
  });
});

// リポを選ばずに作ったタスクでは、空の一覧を並べず、ws_add を案内する。
describe("TestLeadPromptNoRepos", () => {
  test("LeadPromptNoRepos", async () => {
    const { tk, o } = leadTask();
    const got = (await build(tk.with({ checkouts: [], agents: [] }), o)).systemPrompt;

    expect(got).toContain("リポはまだありません。要るリポは `ws_add` で足します。");
    expect(got).toContain("リポは途中で `ws_add` で足せます。");
    expect(got).not.toContain("リポは で");
  });
});

describe("TestSpecAgentInLeadTask", () => {
  test("SpecAgentInLeadTask", async () => {
    const { tk, a } = leadTask();
    const got = await build(tk, a);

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
      "指示はリードから届きます。報告と質問は `ws_msg`（宛先 `lead`）で送ってください。";
    expect(got.systemPrompt).toBe(want);
  });
});

// ブランチを切る前のエージェントには、ブランチ名の代わりに ws_branch を案内する。
describe("TestSpecWithoutBranch", () => {
  test("SpecWithoutBranch", async () => {
    const solo = soloTask();
    const a = solo.a.with({ branch: undefined });
    const tk = task.migrateSolo(solo.tk.with({ agents: [a] }), agent.newLead(agent.newID(), solo.tk.dir));
    const want =
      `あなたはタスク『feature/login』のエージェント tsumugi です。担当は worktree \`${fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")}\` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて \`ws_branch\` を呼んでください。作業を始める前に \`tsumugi:agent-rules\` スキルを使ってください。` +
      "指示はリードから届きます。報告と質問は `ws_msg`（宛先 `lead`）で送ってください。";
    expect((await build(tk, a)).systemPrompt).toBe(want);
  });
});

// ソロから移したタスクの spec: リードの範囲に、ソロだったエージェントの worktree と足したリポが入り、
// ソロだったエージェントは、リードのいるタスクのエージェントとして起動し直せる。
describe("TestSpecMigratedTask", () => {
  test("SpecMigratedTask", async () => {
    const { tk: solo, a } = soloTask();
    const added: task.Checkout = {
      name: agent.newName("aurora"),
      repo: repo.newPath(fspathtest.path("/ghq/github.com/kukv/aurora")),
      repoDir: fspathtest.abs("/ghq/github.com/kukv/aurora"),
      worktree: solo.dir.join("aurora"),
      base: branch.newName("main"),
      branch: undefined,
    };
    const o = agent.newLead(agent.parseID("0193f3a0-0000-7000-8000-000000000003"), solo.dir);
    const tk = task.addCheckouts(task.migrateSolo(solo, o), [added]);

    if (tk.lead === undefined) throw new Error("リードがいません");
    const got = await build(tk, tk.lead);
    // 足したリポはリードの worktree、ソロだったエージェントの worktree はエージェントの worktree になる
    const w = await leadGuard(got).current();
    expect(strs(w.own)).toEqual([fspathtest.path("/ws/alpha/tasks/feature-login/aurora")]);
    expect(strs(w.agents)).toEqual([fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi")]);
    // リードの道具(ws_spawn)が渡ること
    expect(toolNames(got)).toContain("ws_spawn");
    onlyKeepCwd(got);

    const first = tk.agents[0];
    if (first === undefined) throw new Error("エージェントがいません");
    const callers: string[] = [];
    const ag = await build(tk, first, { callers });
    expect(ag.cwd.equals(a.worktree)).toBe(true);
    // エージェントの道具(ws_branch)とガードが渡ること
    expect(toolNames(ag)).toEqual(["ws_msg", "ws_ls", "ws_branch", "ws_launch", "ws_launches", "ws_launch_stop"]);
    const g = agentGuard(ag);
    expect(g.worktree.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login/tsumugi"));
    expect(g.taskDir.toString()).toBe(fspathtest.path("/ws/alpha/tasks/feature-login"));
    // 道具の呼び出し元は、ソロだったエージェントのまま
    expect(await lsCaller(ag, callers)).toBe(a.id.toString());
    noWsEnv(ag);
    expect(ag.allowedTools).toEqual([]);
    // 移したタスクのエージェントには ws_msg を案内する
    expect(ag.systemPrompt).toContain("ws_msg");
  });
});

// リードの範囲は、呼ばれるたびにタスクを引き直して決める。
describe("TestSpecLeadCurrent", () => {
  test("SpecLeadCurrent", async () => {
    const { tk, o } = leadTask();
    const found: { id: string; signal: AbortSignal | undefined }[] = [];
    let now = tk;
    const got = await build(tk, o, {
      find: async (id, signal) => {
        found.push({ id: id.toString(), signal });
        return now;
      },
    });
    const g = leadGuard(got);
    const dir = (n: string) => fspathtest.path(`/ws/alpha/tasks/feature-sso/${n}`);

    // aurora はエージェントが使っているので、リードの worktree は warden-tf だけ
    const ac = new AbortController();
    const first = await g.current(ac.signal);
    expect(strs(first.own)).toEqual([dir("warden-tf")]);
    expect(strs(first.agents)).toEqual([dir("aurora"), dir("aurora-2")]);
    expect(found).toEqual([{ id: tk.id.toString(), signal: ac.signal }]);

    // エージェントがいなくなれば、チェックアウトは全部リードの worktree になる
    now = tk.with({ agents: [] });
    const second = await g.current();
    expect(strs(second.own)).toEqual([dir("aurora"), dir("warden-tf")]);
    expect(strs(second.agents)).toEqual([]);
    expect(found).toHaveLength(2);
  });

  test("タスクを引けなければ投げる", async () => {
    const { tk, o } = leadTask();
    const boom = new Error("boom");
    const g = leadGuard(
      await build(tk, o, {
        find: async () => {
          throw boom;
        },
      }),
    );
    await expect(g.current()).rejects.toBe(boom);
  });
});

// 方針ファイルの役割の節を、役割の指示の後ろに足す。
describe("TestSpecPolicyFile", () => {
  test("SpecPolicyFile", async () => {
    const { tk, o, a } = leadTask();
    const dirs: string[] = [];
    const read: ReadPolicy = async (dir) => {
      dirs.push(dir.toString());
      return "## リード\nL\n## エージェント\nS\n";
    };

    const lead = await build(tk, o, { read });
    expect(lead.systemPrompt).toEndWith("利用者に聞かずに変えないでください。\n\n## ワークスペースの方針\nL");
    const member = await build(tk, a, { read });
    expect(member.systemPrompt).toEndWith("（宛先 `lead`）で送ってください。\n\n## ワークスペースの方針\nS");
    // 方針はタスクのワークスペースのディレクトリから読む
    expect(dirs).toEqual([wsDir().toString(), wsDir().toString()]);
  });

  test("節が無ければ何も足さない", async () => {
    const { tk, a } = leadTask();
    const got = await build(tk, a, { read: async () => "## リード\nL\n" });
    expect(got.systemPrompt).not.toContain("ワークスペースの方針");
  });
});

// 方針ファイルが無ければ、雛形の節を足す。
describe("TestSpecPolicyTemplate", () => {
  test("SpecPolicyTemplate", async () => {
    const { tk, o, a } = leadTask();
    const read: ReadPolicy = async () => undefined;
    for (const ag of [o, a]) {
      const got = await build(tk, ag, { read });
      expect(got.systemPrompt).toEndWith("\n\n## ワークスペースの方針\n" + policy.section(undefined, ag.role));
    }
  });
});

// 方針ファイルを読めなくても起動の指定は作り、雛形の節を足す。取り消しは投げる。
describe("TestSpecPolicyUnreadable", () => {
  test("SpecPolicyUnreadable", async () => {
    const { tk, a } = leadTask();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const got = await build(tk, a, {
        read: async () => {
          throw new Error("EACCES");
        },
      });
      expect(got.systemPrompt).toEndWith("\n\n## ワークスペースの方針\n" + policy.section(undefined, a.role));
      expect(warn).toHaveBeenCalledWith("方針ファイルを読めません", { dir: wsDir().toString(), err: "EACCES" });
    } finally {
      warn.mockRestore();
    }
  });

  test("取り消しは投げる", async () => {
    const { tk, a } = leadTask();
    const ac = new AbortController();
    const reason = new Error("取り消し");
    ac.abort(reason);
    const got = build(tk, a, {
      signal: ac.signal,
      read: async (_dir, signal) => {
        throw signal?.reason;
      },
    });
    await expect(got).rejects.toBe(reason);
  });
});

// ワークスペースを引けなければ、起動の指定を作らずに投げる。
describe("TestSpecWorkspaceNotFound", () => {
  test("SpecWorkspaceNotFound", async () => {
    const { tk, a } = leadTask();
    const missing = new NotFoundError("ワークスペースが見つかりません");
    const got = build(tk, a, {
      findWorkspace: async () => {
        throw missing;
      },
    });
    await expect(got).rejects.toBe(missing);
  });
});

// 承認を求めないワークスペースでは、ws_spec を渡さず、ガードも止めず、指示にも書かない。
describe("TestSpecReviewOff", () => {
  test("SpecReviewOff", async () => {
    const { tk, a } = leadTask();
    const pending = a.with({ approval: "pending" });
    const got = await build(tk.with({ agents: [pending] }), pending, { review: false });

    expect(toolNames(got)).not.toContain("ws_spec");
    expect(await agentGuard(got).approved()).toBe(true);
    expect(got.systemPrompt).not.toContain("ws_spec");
  });
});

// 承認を求めるワークスペースでは、ガードが呼ばれるたびにタスクを引き直して承認の状態を見る。
describe("TestSpecReviewLive", () => {
  test("SpecReviewLive", async () => {
    const { tk, a } = leadTask();
    const pending = a.with({ approval: "pending" });
    let now = tk.with({ agents: [pending] });
    const got = await build(now, pending, { review: true, find: async () => now });

    expect(toolNames(got)).toContain("ws_spec");
    expect(got.systemPrompt).toContain("実装に入る前に spec を `ws_spec` でリードに送り、承認を待ってください。");
    const g = agentGuard(got);
    expect(await g.approved()).toBe(false);

    now = now.with({ agents: [pending.with({ approval: "approved" })] });
    expect(await g.approved()).toBe(true);
  });

  test("承認済みのエージェントには ws_spec の文を足さない", async () => {
    const { tk, a } = leadTask();
    const got = await build(tk, a, { review: true });
    expect(got.systemPrompt).not.toContain("承認を待ってください");
    expect(await agentGuard(got).approved()).toBe(true);
  });

  test("エージェントがタスクから消えていたら、承認されていないとして投げる", async () => {
    const { tk, a } = leadTask();
    const got = await build(tk, a, { review: true, find: async () => tk.with({ agents: [] }) });
    await expect(agentGuard(got).approved()).rejects.toBeInstanceOf(NotFoundError);
  });

  test("リードには承認の文を足さない", async () => {
    const { tk, o } = leadTask();
    const got = await build(tk, o, { review: true });
    expect(got.systemPrompt).not.toContain("承認を待ってください");
  });
});

describe("TestSpecSecret", () => {
  test("エージェントにもリードにも、サンドボックスを使わなくても、鍵の置き場所を全部守らせる", async () => {
    const solo = soloTask();
    const lead = leadTask();
    for (const on of [true, false]) {
      const a = await build(solo.tk, solo.a, { sandbox: on });
      const l = await build(lead.tk, lead.o, { sandbox: on });
      for (const got of [a.hidden, agentGuard(a).secrets, l.hidden, leadGuard(l).secrets]) {
        expect(strs(got)).toEqual(strs(secrets()));
      }
    }
  });
});

// サンドボックスを使うワークスペースでは、役割ごとの書き込みの範囲を、各 worktree の git の置き場から組む。
describe("TestSpecSandbox", () => {
  test("エージェントは担当の worktree と設定の写しの git の置き場から組む", async () => {
    const { tk, a } = leadTask();
    const asked: string[] = [];
    const got = await build(tk, a, {
      gitDirs: async (wt) => {
        asked.push(wt.toString());
        return fakeGitDirs(wt);
      },
    });
    expect(got.sandbox).toEqual(
      sandbox.forAgent({
        worktree: a.worktree,
        own: fakeGitDirs(a.worktree),
        repoDir: a.repoDir,
        copies,
        copyGitDir: fakeGitDirs(copyDir(a.id)).gitDir,
        secrets: secrets(),
      }),
    );
    expect(asked).toEqual([a.worktree.toString(), copyDir(a.id).toString()]);
  });

  test("リードは自分の worktree の git の置き場とエージェントの worktree のパスから組む", async () => {
    const { tk, o } = leadTask();
    const asked: string[] = [];
    const got = await build(tk, o, {
      gitDirs: async (wt) => {
        asked.push(wt.toString());
        return fakeGitDirs(wt);
      },
    });
    const own = task.leadCheckouts(tk).map((c) => c.worktree);
    const agents = tk.agentWorktrees();
    // 確かめる前提: リードの worktree もエージェントの worktree もある
    expect([own.length > 0, agents.length > 0]).toEqual([true, true]);
    expect(got.sandbox).toEqual(
      sandbox.forLead({
        own: task.leadCheckouts(tk).map((c) => ({ ...c, dirs: fakeGitDirs(c.worktree) })),
        agents,
        taskDir: tk.dir,
        copies,
        secrets: secrets(),
      }),
    );
    // エージェントの worktree の git の置き場は引かない(消えていてもリードを起動できる)
    expect(asked).toEqual(strs(own));
  });

  test("使わないワークスペースでは範囲も環境変数も入れず、git の置き場も引かない", async () => {
    const { tk, o, a } = leadTask();
    for (const ag of [o, a]) {
      const got = await build(tk, ag, {
        sandbox: false,
        gitDirs: async () => {
          throw new Error("引いてはいけない");
        },
      });
      expect(got.sandbox).toBeUndefined();
      expect(got.configRoot).toEqual(ag.role === "agent" ? copyDir(ag.id) : undefined);
      expect(strs(got.hidden)).toEqual(strs(secrets()));
      noWsEnv(got);
    }
  });

  test("設定の写しの git の置き場を引けなければ、起動せず投げる", async () => {
    const { tk, a } = leadTask();
    const boom = new Error("boom");
    const got = build(tk, a, {
      gitDirs: async (wt) => {
        if (wt.equals(copyDir(a.id))) throw boom;
        return fakeGitDirs(wt);
      },
    });
    await expect(got).rejects.toBe(boom);
  });

  // リードが引くのは自分の worktree の置き場だけなので、リードではそれが投げた場合になる
  test("エージェントの worktree かリードの worktree の git の置き場を引けなければ、縛らずに起動せず投げる", async () => {
    const { tk, o, a } = leadTask();
    const boom = new Error("boom");
    for (const ag of [o, a]) {
      const got = build(tk, ag, {
        gitDirs: async () => {
          throw boom;
        },
      });
      await expect(got).rejects.toBe(boom);
    }
  });
});
