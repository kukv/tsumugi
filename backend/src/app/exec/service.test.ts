import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type { GuardScope } from "../../domain/guard/guard";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as tasktest from "../task/tasktest/fake";
import * as exectest from "./exectest/fake";
import { Service } from "./service";
import { execTool } from "./tools";

const dir = fspathtest.abs("/ws/alpha/tasks/fix");

// リードの worktree(nimbus)とエージェントの worktree(aurora)が 1 つずつあるタスク。
function newEnv() {
  const name = agent.newName("aurora");
  const of = (n: string) => repo.newPath(fspathtest.path(`/ghq/${n}`));
  const base = branch.newName("main");
  const aurora = agent.newAgent(
    agent.newID(),
    name,
    of("aurora"),
    of("aurora").dir(),
    dir.join("aurora"),
    undefined,
    base,
    "approved",
  );
  const lead = agent.newLead(agent.newID(), dir);
  const t = new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix"),
    dir,
    mode: "lead",
    lead,
    agents: [aurora],
    checkouts: ["aurora", "nimbus"].map((n) => ({
      name: agent.newName(n),
      repo: of(n),
      repoDir: of(n).dir(),
      worktree: dir.join(n),
      branch: undefined,
      base,
    })),
  });
  const tasks = new tasktest.Repository();
  tasks.items = [t];
  const settings = new exectest.Settings();
  settings.policy = { excluded: ["docker *"], refused: ["docker push *"] };
  const checks = new exectest.Checks();
  const programs = new exectest.Programs();
  const svc = new Service({ tasks, settings, checks, programs, limitMs: 1000 });
  const scope: GuardScope = {
    kind: "agent",
    worktree: aurora.worktree,
    taskDir: dir,
    approved: async () => true,
    secrets: [fspathtest.abs("/secret")],
  };
  const call = (a: agent.Member, args: Record<string, string>, signal?: AbortSignal) =>
    execTool(a.role, a.id, scope, true, svc).handle(args, signal);
  return { t, lead, aurora, settings, checks, programs, svc, call };
}

const conflict = (detail: string) => ({ text: `いまの状態ではできません: ${detail}`, isError: true });

describe("ws_exec", () => {
  test("引数の列にして動かし、終了コードと出力を返す", async () => {
    const e = newEnv();
    e.programs.onStart = (p) => {
      p.text = "だめ";
      p.finish(3);
    };
    expect(await e.call(e.aurora, { command: "docker run 'a b'" })).toEqual({
      text: "終了コード: 3\nだめ",
      isError: true,
    });
    expect(e.programs.started.map((p) => [p.args, p.cwd])).toEqual([
      [["docker", "run", "a b"], dir.join("aurora").toString()],
    ]);
  });

  test("リードはタスクのディレクトリか、自分の worktree で動かす", async () => {
    const e = newEnv();
    await e.call(e.lead, { command: "docker ps" });
    await e.call(e.lead, { command: "docker ps", worktree: "nimbus" });
    expect(e.programs.started.map((p) => p.cwd)).toEqual([dir.toString(), dir.join("nimbus").toString()]);
    expect(await e.call(e.lead, { command: "docker ps", worktree: "aurora" })).toEqual(
      conflict("aurora はエージェントの worktree なので、実行できません"),
    );
    expect(await e.call(e.lead, { command: "docker ps", worktree: "zephyr" })).toEqual({
      text: "見つかりません: worktree zephyr はこのタスクにありません",
      isError: true,
    });
    expect(e.programs.started).toHaveLength(2);
  });

  test("ガード、外したもの、拒否したもの、rules の順に照らす", async () => {
    const e = newEnv();
    const where = dir.join("aurora").toString();
    await e.call(e.aurora, { command: `docker "ps"` });
    expect(e.checks.seen).toEqual([`guard ${where} docker "ps"`, `guard ${where} docker ps`, `rules docker "ps"`]);
  });

  test("引用符を外した形でガードに当たれば、動かさない", async () => {
    const e = newEnv();
    e.checks.denied.set("guard docker rm", "守りの理由");
    expect(await e.call(e.aurora, { command: `docker "rm"` })).toEqual(conflict("守りの理由"));
    expect(e.programs.started).toEqual([]);
  });

  test("外していないコマンドは、足し方を添えて断る", async () => {
    const e = newEnv();
    expect(await e.call(e.aurora, { command: "kubectl get pods" })).toEqual(
      conflict(
        '`kubectl get pods` はサンドボックスの外で実行できません。利用者の Claude の設定（/home/.claude/settings.json）の sandbox.excludedCommands に当たるものがありません。要るなら、利用者に追加を頼んでください（例: "kubectl *"）。設定を自分で書き換えないでください',
      ),
    );
    expect(e.programs.started).toEqual([]);
  });

  test("利用者が拒否したコマンドと、rules に当たるコマンドは断る", async () => {
    const e = newEnv();
    expect(await e.call(e.aurora, { command: "docker push a" })).toEqual(
      conflict(
        "`docker push a` は、利用者の Claude の設定で、拒否か確認の対象になっているコマンドです。利用者に頼んでください",
      ),
    );
    e.checks.denied.set("rules docker rm", "rules の理由");
    expect(await e.call(e.aurora, { command: "docker rm" })).toEqual(conflict("rules の理由"));
    expect(e.programs.started).toEqual([]);
  });

  test("設定は呼ばれるたびに読み、読めなければ動かさない", async () => {
    const e = newEnv();
    e.settings.policy = { excluded: ["kubectl *"], refused: [] };
    expect((await e.call(e.aurora, { command: "kubectl version" })).isError).toBe(false);
    e.settings.err = new ConflictError("読めない");
    expect(await e.call(e.aurora, { command: "kubectl version" })).toEqual(conflict("読めない"));
    expect(e.programs.started).toHaveLength(1);
  });

  test("上限を過ぎたら止め、そこまでの出力を返す", async () => {
    const e = newEnv();
    e.programs.onStart = (p) => {
      p.isLate = true;
      p.text = "途中";
    };
    expect(await e.call(e.aurora, { command: "docker build x" })).toEqual({
      text: "30 分たっても終わらないので止めました\n途中",
      isError: true,
    });
    expect(e.programs.started[0]?.stops).toBe(1);
  });
});

describe("止める", () => {
  // 動いたままのコマンドを 1 つ始める。done はその結果。
  async function running(signal?: AbortSignal) {
    const e = newEnv();
    const started = Promise.withResolvers<exectest.Program>();
    e.programs.onStart = (p) => started.resolve(p);
    const done = e.call(e.aurora, { command: "docker logs -f x" }, signal);
    return { ...e, done, program: await started.promise };
  }

  test("取り消すと、コマンドを止めてから返る", async () => {
    const abort = new AbortController();
    const r = await running(abort.signal);
    abort.abort(new Error("中断"));
    expect(await r.done).toEqual({ text: "中断", isError: true });
    expect(r.program.stops).toBe(1);
  });

  test("取り消したあとは起動しない", async () => {
    const e = newEnv();
    expect(await e.call(e.aurora, { command: "docker ps" }, AbortSignal.abort(new Error("中断")))).toEqual({
      text: "中断",
      isError: true,
    });
    expect(e.programs.started).toEqual([]);
  });

  test("タスクか worktree を片づけるとき、その場所のものだけを止める", async () => {
    for (const how of ["task", "worktree"] as const) {
      const r = await running();
      expect(r.svc.isRunning(r.aurora.worktree)).toBe(true);
      await r.svc.stopTask(task.newID());
      await r.svc.stopWorktree(dir.join("nimbus"));
      expect(r.program.stops).toBe(0);
      await (how === "task" ? r.svc.stopTask(r.t.id) : r.svc.stopWorktree(r.aurora.worktree));
      expect(r.program.stops).toBe(1);
      await r.done;
      expect(r.svc.isRunning(r.aurora.worktree)).toBe(false);
    }
  });

  test("アプリを終えるときに止め、そのあとは起動しない", async () => {
    const r = await running();
    await r.svc.stopAll();
    await r.done;
    expect(r.program.stops).toBe(1);
    expect(await r.call(r.aurora, { command: "docker ps" })).toEqual(conflict("アプリを終了しています"));
  });

  test("片づけが上限に当たったら、すぐに止める", async () => {
    const r = await running();
    r.svc.killAll();
    expect(r.program.killed).toBe(true);
    r.program.finish(-1);
    await r.done;
  });
});
