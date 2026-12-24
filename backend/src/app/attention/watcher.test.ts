import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as tasktest from "../task/tasktest/fake";
import * as attentiontest from "./attentiontest/fake";
import { type Request, Watcher } from "./watcher";

// テストでの Close の待ちの上限。本番は 1 秒
const closeTimeoutMs = 50;

// 投げっぱなしの仕事の進みを待つ上限
const waitMs = 1000;

function newAgent(name: string): agent.Agent {
  return agent.newAgent(
    agent.newID(),
    agent.newName(name),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/" + name)),
    fspathtest.abs("/ghq/github.com/kukv/" + name),
    fspathtest.abs("/ws/alpha/tasks/fix-login/" + name),
    branch.newName("fix-login"),
    branch.newName("main"),
  );
}

function soloTask(): task.Task {
  return new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix-login"),
    dir: fspathtest.abs("/ws/alpha/tasks/fix-login"),
    mode: task.modeSolo,
    agents: [newAgent("structure")],
  });
}

// teamTask はオーケストレーターと structure・zitadel-tf のエージェントがいるタスク。
function teamTask(): task.Task {
  return new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix-login"),
    dir: fspathtest.abs("/ws/alpha/tasks/fix-login"),
    mode: task.modeOrchestrated,
    orchestrator: { ok: true, value: agent.newOrchestrator(agent.newID(), fspathtest.abs("/ws/alpha/tasks/fix-login")) },
    agents: [newAgent("structure"), newAgent("zitadel-tf")],
  });
}

function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`${i} 番目がありません`);
  return x;
}

function orchestratorOf(t: task.Task): agent.Agent {
  if (!t.orchestrator.ok) throw new Error("オーケストレーターがいません");
  return t.orchestrator.value;
}

// Go の t.Cleanup(e.w.Close)。テストが終わるたびに閉じる
const opened: Watcher[] = [];
afterEach(async () => {
  for (const w of opened.splice(0)) {
    await w.close();
  }
});

type Env = {
  w: Watcher;
  task: task.Task;
  log: attentiontest.Log;
  notifier: attentiontest.Notifier;
  badge: attentiontest.Badge;
  focused: boolean;
};

// start は呼ばない。テストが終わるときに close する。
function newEnv(tk: task.Task, timeoutMs = closeTimeoutMs): Env {
  const log = new attentiontest.Log();
  const tasks = new tasktest.Repository();
  tasks.items = [tk];
  const e: Env = {
    w: undefined as unknown as Watcher,
    task: tk,
    log,
    notifier: new attentiontest.Notifier(log),
    badge: new attentiontest.Badge(log),
    focused: false,
  };
  e.w = new Watcher({
    tasks,
    notifier: e.notifier,
    badge: e.badge,
    focused: () => e.focused,
    closeTimeoutMs: timeoutMs,
  });
  opened.push(e.w);
  return e;
}

function ask(e: Env, id: agent.ID, requestID: string): void {
  e.w.publish({
    type: "AgentEventAppended",
    agent: id,
    event: new timeline.Event({ kind: timeline.kindPermission, requestID, toolName: "Bash" }),
  });
}

function resolve(e: Env, id: agent.ID, requestID: string): void {
  e.w.publish({
    type: "AgentEventAppended",
    agent: id,
    event: new timeline.Event({ kind: timeline.kindPermissionResolved, requestID, outcome: timeline.outcomeAllow }),
  });
}

function request(e: Env, id: agent.ID, requestID: string): Request {
  return { task: e.task.id, agent: id, requestID };
}

function notify(e: Env, id: agent.ID, title: string, requestID: string): attentiontest.Call {
  return {
    method: "Notify",
    notice: { request: request(e, id, requestID), title, body: "Bash の実行の許可を求めています" },
  };
}

function withdraw(e: Env, id: agent.ID, requestID: string): attentiontest.Call {
  return { method: "Withdraw", request: request(e, id, requestID) };
}

function count(n: number): attentiontest.Call {
  return { method: "SetCount", count: n };
}

// settle はマイクロタスクを流し切る(Go の synctest.Wait に当たる)。
// フェイクはどれもマイクロタスクで決まるので、マクロタスクを 1 つ待てば、止められていない仕事は全部進み終える。
function settle(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

// wantCalls は見張りがすることをし終えるのを待ち、最初からの呼び出しの全部を確かめる。
async function wantCalls(e: Env, ...want: attentiontest.Call[]): Promise<void> {
  await e.log.waitFor(want.length, waitMs);
  await settle();
  expect(e.log.all()).toEqual(want);
}

const structureTitle = "fix-login / structure";
const zitadelTitle = "fix-login / zitadel-tf";
const orchestratorTitle = "fix-login / オーケストレーター";

describe("TestNotifiesWaitingRequest", () => {
  test("ソロのエージェント", async () => {
    const e = newEnv(soloTask());
    const st = at(e.task.agents, 0).id;
    e.w.start();
    ask(e, st, "r1");
    // 通知は時間がかかることがあるので、バッジが先
    await wantCalls(e, count(1), notify(e, st, structureTitle, "r1"));
  });

  test("オーケストレーター", async () => {
    const e = newEnv(teamTask());
    const o = orchestratorOf(e.task).id;
    e.w.start();
    ask(e, o, "r1");
    await wantCalls(e, count(1), notify(e, o, orchestratorTitle, "r1"));
  });

  test("表示名を付けたタスク", async () => {
    const e = newEnv(soloTask().rename(task.newTitle("ログインの修正")));
    const st = at(e.task.agents, 0).id;
    e.w.start();
    ask(e, st, "r1");
    await wantCalls(e, count(1), notify(e, st, "ログインの修正 / structure", "r1"));
  });
});

describe("TestNoNotificationForViewedConversation", () => {
  const tests: Record<string, { viewOther: boolean; focused: boolean; notified: boolean }> = {
    見ている会話で窓が前面: { viewOther: false, focused: true, notified: false },
    見ている会話で窓が後ろ: { viewOther: false, focused: false, notified: true },
    別の会話を見ていて窓が前面: { viewOther: true, focused: true, notified: true },
  };
  for (const [name, tt] of Object.entries(tests)) {
    test(name, async () => {
      const e = newEnv(teamTask());
      const st = at(e.task.agents, 0).id;
      const other = at(e.task.agents, 1).id;
      e.focused = tt.focused;
      // 見ているかは、届いたときではなく見張りが扱うときに決める
      ask(e, st, "r1");
      if (tt.viewOther) {
        e.w.setViewing(other, true);
      } else {
        e.w.setViewing(st, true);
      }
      e.w.start();
      const want = [count(1)];
      if (tt.notified) {
        want.push(notify(e, st, structureTitle, "r1"));
      }
      await wantCalls(e, ...want);
    });
  }

  test("見ていて出さなかった確認は、会話を離れても出さない", async () => {
    const e = newEnv(teamTask());
    const st = at(e.task.agents, 0).id;
    e.focused = true;
    e.w.setViewing(st, true);
    e.w.start();
    ask(e, st, "r1");
    await wantCalls(e, count(1));

    e.w.setViewing(st, false);
    ask(e, st, "r2");
    await wantCalls(e, count(1), count(2), notify(e, st, structureTitle, "r2"));

    // 出していない通知は消さない
    resolve(e, st, "r1");
    await wantCalls(e, count(1), count(2), notify(e, st, structureTitle, "r2"), count(1));
  });
});

describe("TestBadgeCountsRequests", () => {
  test("BadgeCountsRequests", async () => {
    const e = newEnv(teamTask());
    const st = at(e.task.agents, 0).id;
    const zi = at(e.task.agents, 1).id;
    ask(e, st, "r1");
    ask(e, st, "r2");
    ask(e, zi, "r3");
    e.w.start();
    const want = [
      count(3),
      notify(e, st, structureTitle, "r1"),
      notify(e, st, structureTitle, "r2"),
      notify(e, zi, zitadelTitle, "r3"),
    ];
    await wantCalls(e, ...want);

    // 別のエージェントの同じ ID では外れない
    resolve(e, zi, "r1");
    await wantCalls(e, ...want);

    resolve(e, st, "r1");
    want.push(count(2), withdraw(e, st, "r1"));
    await wantCalls(e, ...want);

    resolve(e, st, "r2");
    want.push(count(1), withdraw(e, st, "r2"));
    await wantCalls(e, ...want);

    resolve(e, zi, "r3");
    want.push(count(0), withdraw(e, zi, "r3"));
    await wantCalls(e, ...want);
  });
});

describe("TestResolvedBeforeNotify", () => {
  test("ResolvedBeforeNotify", async () => {
    const e = newEnv(soloTask());
    const st = at(e.task.agents, 0).id;
    ask(e, st, "r1");
    resolve(e, st, "r1");
    e.w.start();
    await wantCalls(e);
  });
});

// 通知を出している途中で片づいた確認は、出し終わったら消す。まだ出していなかった確認は、もう出さない。
describe("TestResolvedDuringNotify", () => {
  test("ResolvedDuringNotify", async () => {
    const e = newEnv(teamTask());
    const block = Promise.withResolvers<void>();
    e.notifier.block = block.promise;
    const st = at(e.task.agents, 0).id;
    const zi = at(e.task.agents, 1).id;
    ask(e, st, "r1");
    ask(e, st, "r2");
    ask(e, zi, "r3");
    e.w.start();
    await wantCalls(e, count(3), notify(e, st, structureTitle, "r1"));

    resolve(e, st, "r1");
    resolve(e, st, "r2");
    block.resolve();
    await wantCalls(
      e,
      count(3),
      notify(e, st, structureTitle, "r1"),
      count(1),
      withdraw(e, st, "r1"),
      notify(e, zi, zitadelTitle, "r3"),
    );
  });
});

describe("TestStoppedAgentDropsRequests", () => {
  for (const status of [agent.statusStopped]) {
    test(status, async () => {
      const e = newEnv(teamTask());
      const st = at(e.task.agents, 0).id;
      const zi = at(e.task.agents, 1).id;
      ask(e, st, "r1");
      ask(e, zi, "r2");
      ask(e, st, "r3");
      e.w.start();
      const want = [
        count(3),
        notify(e, st, structureTitle, "r1"),
        notify(e, zi, zitadelTitle, "r2"),
        notify(e, st, structureTitle, "r3"),
      ];
      await wantCalls(e, ...want);

      // 動いているあいだの状態の変化では外さない
      e.w.publish({ type: "AgentStatusChanged", agent: st, status: agent.statusWaiting });
      await wantCalls(e, ...want);

      e.w.publish({ type: "AgentStatusChanged", agent: st, status });
      want.push(count(1), withdraw(e, st, "r1"), withdraw(e, st, "r3"));
      await wantCalls(e, ...want);
    });
  }
});

describe("TestNotifyFailureKeepsBadge", () => {
  test("NotifyFailureKeepsBadge", async () => {
    const e = newEnv(soloTask());
    e.notifier.err = new Error("通知を出せません");
    const st = at(e.task.agents, 0).id;
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      e.w.start();
      ask(e, st, "r1");
      await wantCalls(e, count(1), notify(e, st, structureTitle, "r1"));

      ask(e, st, "r2");
      const want = [count(1), notify(e, st, structureTitle, "r1"), count(2), notify(e, st, structureTitle, "r2")];
      await wantCalls(e, ...want);

      // エラーでも通知は出ていることがあるので、片づいたら消す
      resolve(e, st, "r1");
      want.push(count(1), withdraw(e, st, "r1"));
      await wantCalls(e, ...want);
      expect(errLog).toHaveBeenCalledWith("返事待ちを通知できません", { agent: st.toString(), err: "通知を出せません" });
    } finally {
      errLog.mockRestore();
    }
  });
});

// タスクを引けない確認(閉じた直後など)は、件数に数えるだけで通知しない。あとからの確認は止めない。
describe("TestUnknownAgentIsNotNotified", () => {
  test("UnknownAgentIsNotNotified", async () => {
    const e = newEnv(soloTask());
    const st = at(e.task.agents, 0).id;
    const gone = agent.newID();
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      e.w.start();
      ask(e, gone, "r1");
      await wantCalls(e, count(1));

      ask(e, st, "r2");
      await wantCalls(e, count(1), count(2), notify(e, st, structureTitle, "r2"));

      resolve(e, gone, "r1");
      await wantCalls(e, count(1), count(2), notify(e, st, structureTitle, "r2"), count(1));
      expect(errLog).toHaveBeenCalledWith("返事待ちのエージェントのタスクが分からないので通知しません", {
        agent: gone.toString(),
        err: `見つかりません: agent ${gone.toString()}`,
      });
    } finally {
      errLog.mockRestore();
    }
  });
});

// Go は synctest の時計で「待った時間」を測る。TS の publish と setViewing は同期のメソッドなので待ちようがなく、
// close が上限(テストでは closeTimeoutMs)で戻ることを確かめる。
describe("TestPublishDoesNotBlock", () => {
  test("PublishDoesNotBlock", async () => {
    const e = newEnv(soloTask());
    const block = Promise.withResolvers<void>();
    e.badge.block = block.promise;
    const st = at(e.task.agents, 0).id;
    e.w.start();
    ask(e, st, "r0");
    await wantCalls(e, count(1)); // setCount の中で止まっている

    for (let i = 0; i < 2000; i++) {
      ask(e, st, `r${i + 1}`);
    }
    e.w.setViewing(st, true);

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const start = performance.now();
      await e.w.close();
      const d = performance.now() - start;
      expect(d).toBeGreaterThanOrEqual(closeTimeoutMs - 5);
      expect(d).toBeLessThan(1500);
      expect(warn).toHaveBeenCalledWith("返事待ちの見張りが止まらないまま終了します");
    } finally {
      warn.mockRestore();
    }

    // 待ちきれずに終えたあとで setCount が戻っても、もう通知は出さない(終了時に消した通知が、また出てしまうため)
    block.resolve();
    await wantCalls(e, count(1));
  });
});

describe("TestCloseWithoutStart", () => {
  test("CloseWithoutStart", async () => {
    const e = newEnv(soloTask());
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const start = performance.now();
      await e.w.close();
      await e.w.close();
      // 上限まで待たずに戻る
      expect(performance.now() - start).toBeLessThan(closeTimeoutMs);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    // 閉じたあとの start では動き出さない
    ask(e, at(e.task.agents, 0).id, "r1");
    e.w.start();
    await wantCalls(e);
  });
});

// Go に無いテスト。step の await のあいだに close が取り消すと、合図を待つ前に取り消し済みの signal を見ることになる。
// Go の select は ctx.Done() ですぐ抜けるので、TS でも上限まで待たずに終わる。
describe("CloseRightAfterStart", () => {
  test("start の直後の close は、見張りの終わりを上限まで待たない", async () => {
    const e = newEnv(soloTask(), 1000);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      e.w.start(); // run は step を await している
      const start = performance.now();
      await e.w.close();
      expect(performance.now() - start).toBeLessThan(500);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
