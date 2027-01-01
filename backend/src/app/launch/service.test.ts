import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import { newCommand } from "../../domain/launch/launch";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as tasktest from "../task/tasktest/fake";
import * as launchtest from "./launchtest/fake";
import { Service } from "./service";
import { launchTools } from "./tools";

const dev = newCommand("mise run dev");

function newTask(): { t: task.Task; lead: agent.ID; aurora: agent.ID; nimbus: agent.ID } {
  const dir = fspathtest.abs("/ws/alpha/tasks/fix");
  const member = (name: string) => {
    const r = repo.newPath(fspathtest.path(`/ghq/${name}`));
    return agent.newAgent(
      agent.newID(),
      agent.newName(name),
      r,
      r.dir(),
      dir.join(name),
      undefined,
      branch.newName("main"),
      "approved",
    );
  };
  const lead = agent.newLead(agent.newID(), dir);
  const [aurora, nimbus] = [member("aurora"), member("nimbus")];
  const t = new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix"),
    dir,
    mode: "lead",
    lead,
    agents: [aurora, nimbus],
  });
  return { t, lead: lead.id, aurora: aurora.id, nimbus: nimbus.id };
}

function newEnv() {
  const ids = newTask();
  const tasks = new tasktest.Repository();
  tasks.items = [ids.t];
  const approvals = new launchtest.Approvals();
  const programs = new launchtest.Programs();
  const asked: unknown[] = [];
  const env = {
    ...ids,
    tasks,
    approvals,
    programs,
    asked,
    allow: true,
    svc: new Service({ tasks, approvals, programs }),
    ask: async (input: Readonly<Record<string, string>>) => {
      asked.push(input);
      return env.allow;
    },
  };
  return env;
}

const caught = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

describe("Service.launch", () => {
  test("初めてのコマンドだけ確かめ、同じリポジトリの次の起動では確かめない", async () => {
    const e = newEnv();
    await e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
    await e.svc.launch(e.lead, { command: dev, worktree: agent.newName("aurora") }, e.ask);
    expect(e.asked).toEqual([{ command: "mise run dev", worktree: "aurora" }]);
    expect(e.programs.started.map((p) => p.args)).toEqual([
      ["mise", "run", "dev"],
      ["mise", "run", "dev"],
    ]);

    // 別のリポジトリと、違うコマンドは確かめ直す
    await e.svc.launch(e.nimbus, { command: dev, worktree: undefined }, e.ask);
    await e.svc.launch(e.aurora, { command: newCommand("mise run storybook"), worktree: undefined }, e.ask);
    expect(e.asked).toHaveLength(3);
  });

  test("許可されなければ、起動も保存もしない", async () => {
    const e = newEnv();
    e.allow = false;
    const err = await caught(e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: 利用者の許可が得られなかったので、起動していません");
    expect(e.programs.started).toEqual([]);
    expect(e.approvals.items).toEqual([]);
  });

  test("同じ worktree の同じコマンドは、前のものを止めてから起動し直す", async () => {
    const e = newEnv();
    const run = () => e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
    await run();
    await Promise.all([run(), run()]);
    expect(e.programs.started.map((p) => p.exitCode())).toEqual([-1, -1, undefined]);
    expect((await e.svc.list(e.aurora)).map((l) => l.launch.id)).toEqual(["3"]);
  });

  test("確かめているあいだにタスクが消えたら起動しない", async () => {
    const e = newEnv();
    const ask = async () => {
      e.tasks.items = [];
      return true;
    };
    const err = await caught(e.svc.launch(e.aurora, { command: dev, worktree: undefined }, ask));
    expect(err).toBeInstanceOf(NotFoundError);
    expect(e.programs.started).toEqual([]);
  });

  test("stopAll のあとは起動しない", async () => {
    const e = newEnv();
    await e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
    await e.svc.stopAll();
    const err = await caught(e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask));
    expect((err as Error).message).toBe("いまの状態ではできません: アプリを終了しています");
    expect(e.programs.started.map((p) => p.exitCode())).toEqual([-1]);
  });
});

describe("Service.list と stop", () => {
  test("エージェントには担当の worktree の起動だけが見え、ほかは止められない", async () => {
    const e = newEnv();
    await e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
    await e.svc.launch(e.nimbus, { command: dev, worktree: undefined }, e.ask);
    expect((await e.svc.list(e.lead)).map((l) => l.launch.name)).toEqual(["aurora", "nimbus"]);
    expect((await e.svc.list(e.nimbus)).map((l) => l.launch.name)).toEqual(["nimbus"]);

    const err = await caught(e.svc.stop(e.nimbus, "1"));
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe("見つかりません: 起動 1 はありません");
    expect((await e.svc.stop(e.lead, "1")).exitCode).toBe(-1);
  });

  test("stopTask はそのタスクの起動だけを止めて忘れる", async () => {
    const e = newEnv();
    const other = newTask();
    e.tasks.items = [e.t, other.t];
    await e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
    await e.svc.launch(other.aurora, { command: dev, worktree: undefined }, e.ask);
    await e.svc.stopTask(e.t.id);
    expect(e.programs.started.map((p) => p.exitCode())).toEqual([-1, undefined]);
    expect(await e.svc.list(e.lead)).toEqual([]);
  });
});

test("stopWorktree はその worktree の起動だけを止めて忘れ、isRunning は動いているかを返す", async () => {
  const e = newEnv();
  await e.svc.launch(e.aurora, { command: dev, worktree: undefined }, e.ask);
  const worktree = e.t.agent(e.aurora).worktree;
  expect([e.svc.isRunning(worktree), e.svc.isRunning(e.t.dir)]).toEqual([true, false]);
  await e.svc.stopWorktree(e.t.dir);
  expect(e.svc.isRunning(worktree)).toBe(true);
  await e.svc.stopWorktree(worktree);
  expect(e.svc.isRunning(worktree)).toBe(false);
  expect(await e.svc.list(e.lead)).toEqual([]);
});

describe("launchTools", () => {
  test("起動の結果に、番号と状態と出力を載せ、失敗して終わったら道具のエラーにする", async () => {
    const e = newEnv();
    const tool = (name: string) => {
      const t = launchTools("agent", e.aurora, e.svc).find((x) => x.name === name);
      if (t === undefined) throw new Error(`${name} が無い`);
      return t;
    };
    const ok = await tool("ws_launch").handle({ command: "mise run dev" }, undefined, e.ask);
    expect(ok).toEqual({ text: "1: 動作中、aurora、mise run dev\n出力の末尾:\n（まだありません）", isError: false });
    const p = e.programs.started[0];
    if (p === undefined) throw new Error("起動していない");
    p.code = 1;
    p.text = "port in use";
    const text = "1: 終了（コード 1）、aurora、mise run dev";
    expect(await tool("ws_launches").handle({})).toEqual({ text, isError: false });
    expect((await tool("ws_launches").handle({ id: "1" })).text).toBe(`${text}\n出力の末尾:\nport in use`);
  });

  test("ask を渡されなければ、許可していないコマンドを起動しない", async () => {
    const e = newEnv();
    const [t] = launchTools("agent", e.aurora, e.svc);
    expect((await t?.handle({ command: "mise run dev" }))?.isError).toBe(true);
    expect(e.programs.started).toEqual([]);
  });
});
