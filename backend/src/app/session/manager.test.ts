import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../../domain/errors";
import type * as sandbox from "../../domain/sandbox/sandbox";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as usage from "../../domain/usage/usage";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
import { settle } from "../apptest/settle";
import type { Sessions } from "../orchestration/service";
import type { Stopper } from "../task/deps";
import { QueuedError } from "./errors";
import {
  askInput,
  cancelEvent,
  commands,
  describeEvents,
  type Env,
  events,
  fromEvent,
  newEnv,
  newEnvWith,
  newTask,
  now,
  permissionEvent,
  permissionItem,
  probeSpec,
  questionEvent,
  questionItem,
  queued,
  resolvedEvents,
  send,
  specEnv,
  turnEnd,
  waitCommands,
  waitFor,
  waitStatus,
} from "./helpers.test";

test("作業の要約を記録の保存後に返し、停止すると次の起動に引き継がない", async () => {
  const e = newEnv("");
  await send(e, "hello");
  const key = e.id.toString();
  const tool = timelinetest.event({
    kind: "tool_use",
    toolUseID: "t1",
    toolName: "Bash",
    input: { command: "bun test" },
  });
  const release = e.tl.holdAppend((ev) => ev.kind === "tool_use");
  try {
    e.cli.last().emit(tool);
    await waitFor(e, "道具の記録が保存待ち", () => e.tl.appendsWaiting() === 1);
    expect(e.m.currentWorks().get(key)).toEqual({ text: "応答を作成中", detail: "" });
  } finally {
    release();
  }
  await e.rec.waitFor((ev) => ev.type === "AgentEventAppended" && ev.event.kind === "tool_use", 1000);
  expect(e.m.currentWorks().get(key)).toEqual({ text: "Bash: bun test", detail: "bun test" });
  await e.m.stop(e.id);
  expect(e.m.currentWorks().has(key)).toBe(false);

  await send(e, "続けて");
  expect(e.m.currentWorks().get(key)).toEqual({ text: "応答を作成中", detail: "" });
});

test("対応待ちの要約を返し、回答してターンが終わると一覧から外す", async () => {
  const e = newEnv("");
  await send(e, "hello");
  const key = e.id.toString();
  const p = e.cli.last();
  p.emit(permissionEvent("r1"));
  await waitStatus(e, "waiting");
  expect(e.m.currentWorks().get(key)).toEqual({ text: "許可待ち: Bash git push", detail: "git push" });

  await e.m.respondPermission(e.id, "r1", false);
  p.emit(turnEnd());
  await waitStatus(e, "idle");
  expect(e.m.currentWorks().has(key)).toBe(false);
});

describe("TestSendStartsWithResume", () => {
  test("SendStartsWithResume", async () => {
    const e = newEnv("s1");
    await send(e, "hello");

    const starts = e.cli.starts();
    expect(starts.length).toBe(1);
    expect(starts[0]?.resume?.toString()).toBe("s1");
    expect(starts[0]?.cwd).toEqual(e.a.worktree);
    expect(e.cli.last().sent()).toEqual(["hello"]);
    const evs = await events(e);
    expect(evs.length).toBe(1);
    expect(evs[0].kind === "message").toBe(true);
    expect(evs[0].role === "user").toBe(true);
    expect(evs[0].text).toBe("hello");
    expect(evs[0].at.getTime()).toBe(now.getTime());
    const published = e.rec.events();
    expect(published.length).toBeGreaterThanOrEqual(2);
    // 起動できてから会話に残す
    const ev = published[1];
    expect(ev.type).toBe("AgentEventAppended");
    if (ev.type !== "AgentEventAppended") return;
    expect(ev.agent.equals(e.id)).toBe(true);
    expect(ev.event).toMatchObject({ kind: "message", text: "hello" });
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

describe("TestSendFirstTimeNoResume", () => {
  test("SendFirstTimeNoResume", async () => {
    const e = newEnv("");
    await send(e, "hello");

    const starts = e.cli.starts();
    expect(starts.length).toBe(1);
    expect(starts[0].resume).toBeUndefined();
    e.cli.last().emit(timelinetest.event({ kind: "session", at: now, sessionID: "s2" }));
    await waitFor(e, "session saved", async () => {
      const tk = await e.store.findByAgent(e.id);
      const sid = tk.agent(e.id).session();
      return sid?.toString() === "s2";
    });
  });
});

describe("TestConcurrentSendStartsOnce", () => {
  test("ConcurrentSendStartsOnce", async () => {
    const e = newEnv("");
    await Promise.all(Array.from({ length: 10 }, (_, i) => e.m.send(e.id, `m${i}`, [])));
    expect(e.cli.starts().length).toBe(1);
    expect(e.cli.last().sent().length).toBe(10);
    expect((await events(e)).length).toBe(10);
  });
});

describe("TestPermissionFlow", () => {
  test("PermissionFlow", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();

    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    expect((await permissionItem(e, "r1")).permission === "pending").toBe(true);

    await e.m.respondPermission(e.id, "r1", true);
    let resp = p.responses();
    expect(resp.length).toBe(1);
    expect(resp[0].requestID).toBe("r1");
    expect(resp[0].allow).toBe(true);
    expect(resp[0].input).toEqual({ command: "git push" });
    expect(e.m.status(e.id) === "working").toBe(true);
    const evs = await events(e);
    const last = evs.at(-1)!;
    expect(last.kind === "permission_resolved").toBe(true);
    expect(last.requestID).toBe("r1");
    expect(last.outcome === "allow").toBe(true);
    expect((await permissionItem(e, "r1")).permission === "allow").toBe(true);

    // 拒否は決まった理由を添えて返す
    p.emit(permissionEvent("r2"));
    await waitStatus(e, "waiting");
    await e.m.respondPermission(e.id, "r2", false);
    resp = p.responses();
    expect(resp.length).toBe(2);
    expect(resp[1].allow).toBe(false);
    expect(resp[1].denyMessage).toBe("利用者が拒否しました");
    expect((await permissionItem(e, "r2")).permission === "deny").toBe(true);
  });
});

describe("TestCancelledPermissionExpires", () => {
  test("CancelledPermissionExpires", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    p.emit(cancelEvent("r1"));
    p.emit(cancelEvent("r1")); // 2 回目は記録しない
    p.emit(turnEnd());
    await waitStatus(e, "idle");

    expect((await permissionItem(e, "r1")).permission === "expired").toBe(true);
    const { saved, published } = await resolvedEvents(e, "r1");
    expect(saved.length).toBe(1);
    expect(saved[0].outcome === "expired").toBe(true);
    expect(published.length).toBe(1);
    const err = e.m.respondPermission(e.id, "r1", true);
    await expect(err).rejects.toBeInstanceOf(NotFoundError);
    await expect(err).rejects.toThrow("見つかりません: permission request r1");
    expect(p.responses().length).toBe(0);
  });
});

// 答えたのとすれ違って取り下げが届いても、答えた結果を残し、二重に記録しない。
describe("TestCancelAfterAnswerIsIgnored", () => {
  test("CancelAfterAnswerIsIgnored", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    await e.m.respondPermission(e.id, "r1", true);
    p.emit(cancelEvent("r1"));
    p.emit(turnEnd());
    await waitStatus(e, "idle");

    const { saved, published } = await resolvedEvents(e, "r1");
    expect(saved.length).toBe(1);
    expect(saved[0].outcome === "allow").toBe(true);
    expect(published.length).toBe(1);
  });
});

// 取り下げを保存できなかったら発行もせず、待ちに残す。プロセスが終わったときに無効として記録される。
describe("TestCancelStaysPendingWhenSaveFails", () => {
  test("CancelStaysPendingWhenSaveFails", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");

    // 保存できなかったことはログに残す(出力には出さない)
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      e.tl.failAppend(new Error("disk full"));
      p.emit(cancelEvent("r1"));
      await waitFor(e, "append rejected", () => e.tl.rejected() === 1);
      expect((await permissionItem(e, "r1")).permission === "pending").toBe(true);
      expect((await resolvedEvents(e, "r1")).published.length).toBe(0);
      expect(logged).toHaveBeenCalledWith("エージェントの記録を保存できません", expect.anything());
    } finally {
      logged.mockRestore();
    }

    e.tl.failAppend(undefined);
    p.close();
    await waitStatus(e, "stopped");
    const { saved, published } = await resolvedEvents(e, "r1");
    expect(saved.length).toBe(1);
    expect(saved[0].outcome === "expired").toBe(true);
    expect(published.length).toBe(1);
  });
});

describe("TestStaysWaitingWhileAnotherIsPending", () => {
  test("StaysWaitingWhileAnotherIsPending", async () => {
    const e = newEnv("");
    await send(e, "read");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    p.emit(permissionEvent("r2"));
    await waitFor(e, "r2 saved", async () => (await events(e)).length === 3);

    await e.m.respondPermission(e.id, "r1", true);
    expect(e.m.status(e.id) === "waiting").toBe(true);
    // 答えた道具の結果が届いても、r2 の返事待ちは消えない
    p.emit(timelinetest.event({ kind: "tool_result", at: now, toolUseID: "t1", output: "ok" }));
    await waitFor(e, "tool_result saved", async () => (await events(e)).length === 5);
    expect(e.m.status(e.id) === "waiting").toBe(true);

    await e.m.respondPermission(e.id, "r2", true);
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

// 確認が残ったままターンが終わっても、返事待ちの印を消さない(件数と通知には残っているため)。
describe("TestTurnEndKeepsWaitingWhilePending", () => {
  test("TurnEndKeepsWaitingWhilePending", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    p.emit(turnEnd());
    await waitFor(e, "turn_end saved", async () => (await events(e)).length === 3);
    expect(e.m.status(e.id) === "waiting").toBe(true);

    // 次の指示を送っても、確認に答えるまでは返事待ちのまま
    await send(e, "続けて");
    expect(e.m.status(e.id) === "waiting").toBe(true);

    await e.m.respondPermission(e.id, "r1", true);
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

describe("TestAnswerQuestion", () => {
  test("AnswerQuestion", async () => {
    const e = newEnv("");
    await send(e, "色を聞いて");
    const p = e.cli.last();
    p.emit(questionEvent("q1"));
    await waitStatus(e, "waiting");
    expect((await questionItem(e, "q1")).permission === "pending").toBe(true);

    const answers = new Map([["好きな色は？", "青"]]);
    await e.m.answerQuestion(e.id, "q1", answers);
    const resp = p.responses();
    expect(resp.length).toBe(1);
    expect(resp[0].requestID).toBe("q1");
    expect(resp[0].allow).toBe(true);
    expect(resp[0].input).toEqual({ answers: { "好きな色は？": "青" }, ...askInput });
    expect(e.m.status(e.id) === "working").toBe(true);
    const evs = await events(e);
    const last = evs.at(-1)!;
    expect(last.kind === "permission_resolved").toBe(true);
    expect(last.requestID).toBe("q1");
    expect(last.outcome === "allow").toBe(true);
    expect(last.answers).toEqual(answers);
    const it = await questionItem(e, "q1");
    expect(it.permission === "allow").toBe(true);
    expect(it.answers).toEqual(answers);
    // 答えたあとは待っていないので、もう一度は答えられない
    await expect(e.m.answerQuestion(e.id, "q1", answers)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("TestAnswerQuestionMissingAnswer", () => {
  test("AnswerQuestionMissingAnswer", async () => {
    const e = newEnv("");
    await send(e, "色を聞いて");
    const p = e.cli.last();
    p.emit(questionEvent("q1"));
    await waitStatus(e, "waiting");

    await expect(e.m.answerQuestion(e.id, "q1", new Map([["好きな色は？", ""]]))).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(p.responses().length).toBe(0);
    // 何も送っていないので、まだ待っている
    expect((await questionItem(e, "q1")).permission === "pending").toBe(true);
  });
});

describe("TestDeclineQuestion", () => {
  test("DeclineQuestion", async () => {
    const e = newEnv("");
    await send(e, "色を聞いて");
    const p = e.cli.last();
    p.emit(questionEvent("q1"));
    await waitStatus(e, "waiting");

    await e.m.respondPermission(e.id, "q1", false);
    const resp = p.responses();
    expect(resp.length).toBe(1);
    expect(resp[0].allow).toBe(false);
    expect(resp[0].denyMessage).toBe("User declined");
    expect((await questionItem(e, "q1")).permission === "deny").toBe(true);
  });
});

describe("TestProcessDiesWhileWaiting", () => {
  test("ProcessDiesWhileWaiting", async () => {
    const e = newEnv("s1");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");

    p.close();
    await waitStatus(e, "stopped");

    const evs = await events(e);
    const last = evs.at(-1)!;
    expect(last.kind === "permission_resolved").toBe(true);
    expect(last.requestID).toBe("r1");
    expect(last.outcome === "expired").toBe(true);
    expect((await permissionItem(e, "r1")).permission === "expired").toBe(true);
    expect(describeEvents(e.rec.events()).slice(-2)).toEqual(["event:permission_resolved", "status:stopped"]);
    await expect(e.m.respondPermission(e.id, "r1", true)).rejects.toBeInstanceOf(NotFoundError);

    await send(e, "again");
    const starts = e.cli.starts();
    expect(starts.length).toBe(2);
    expect(starts[1].resume?.toString()).toBe("s1");
    expect(e.cli.last().sent()).toEqual(["again"]);
  });
});

describe("TestSendDoesNotStartWhenPrepareFails", () => {
  test("SendDoesNotStartWhenPrepareFails", async () => {
    const e = newEnv("");
    const refused = new ConflictError("フックが働くことを確かめられないため、エージェントを起動しません: x");
    e.cli.failPrepare(refused);

    await expect(e.m.send(e.id, "hello", [])).rejects.toBe(refused);
    expect(e.cli.starts().length).toBe(0);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    expect(describeEvents(e.rec.events())).toContain("status:stopped");
  });
});

describe("TestSendDoesNotStartWhenSpecFails", () => {
  test("SendDoesNotStartWhenSpecFails", async () => {
    const e = newEnv("");
    const boom = new Error("ワークスペースを引けません");
    e.failSpec(boom);

    await expect(e.m.send(e.id, "hello", [])).rejects.toBe(boom);
    expect(e.cli.starts().length).toBe(0);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    expect(describeEvents(e.rec.events())).toContain("status:stopped");
  });
});

describe("TestStartUsesPreparedOptions", () => {
  test("StartUsesPreparedOptions", async () => {
    const e = newEnv("");
    e.cli.addOnPrepare("PREPARED=1");
    await send(e, "hello");

    const starts = e.cli.starts();
    expect(starts.length).toBe(1);
    expect(starts[0].env).toEqual([...specEnv, "PREPARED=1"]);
  });
});

describe("TestPublishOrder", () => {
  test("PublishOrder", async () => {
    const e = newEnv("");
    await send(e, "hello");
    const want = ["status:starting", "event:message", "status:working"];
    expect(describeEvents(e.rec.events())).toEqual(want);

    const p = e.cli.last();
    p.emit(timelinetest.event({ kind: "message", at: now, role: "assistant", text: "ok" }));
    p.emit(timelinetest.event({ kind: "tool_use", at: now, toolUseID: "t1", toolName: "Read" }));
    p.emit(turnEnd());
    await waitStatus(e, "idle");
    want.push("event:message", "event:tool_use", "event:turn_end", "status:idle");
    expect(describeEvents(e.rec.events())).toEqual(want);

    // 保存に失敗したら発行しない。保存できなかったことはログに残す(出力には出さない)
    const boom = new Error("disk full");
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      e.tl.failAppend(boom);
      await expect(e.m.send(e.id, "lost", [])).rejects.toBe(boom);
      expect(p.sent()).toEqual(["hello"]);
      p.emit(timelinetest.event({ kind: "tool_use", at: now, toolUseID: "t2", toolName: "Read" }));
      await waitFor(e, "failed append of tool_use", () => e.tl.rejected() === 2);
      expect(logged).toHaveBeenCalledWith("エージェントの記録を保存できません", expect.anything());
    } finally {
      logged.mockRestore();
    }
    e.tl.failAppend(undefined);
    p.emit(timelinetest.event({ kind: "message", at: now, role: "assistant", text: "after" }));
    await waitStatus(e, "working");
    want.push("event:message", "status:working");
    expect(describeEvents(e.rec.events())).toEqual(want);
  });
});

describe("TestStopAll", () => {
  test("StopAll", async () => {
    const e = newEnv("");
    const other = newTask("harbor", "");
    await e.store.save(other);
    const otherID = other.agents[0].id;
    await send(e, "a");
    const p1 = e.cli.last();
    await e.m.send(otherID, "b", []);
    const p2 = e.cli.last();

    await e.m.stopAll();
    expect(p1.stops()).toBe(1);
    expect(p2.stops()).toBe(1);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    expect(e.m.status(otherID) === "stopped").toBe(true);
    // 止めたものに stop を呼んでもよい(task.Service.close が呼ぶ)。Manager は task の Stopper を満たす
    const stopper: Stopper = e.m;
    await stopper.stop(e.id);
    // Manager は orchestration の Sessions も満たす
    const sessions: Sessions = e.m;
    expect(sessions.status(e.id) === "stopped").toBe(true);
  });
});

// 片づけが上限に当たったときは op が詰まっている前提なので、killAll は op も mu も取らずに止める。それを確かめる。
describe("killAll", () => {
  test("killAll は op が詰まっていても動いているプロセスをすべて kill する", async () => {
    const e = newEnv("");
    const other = newTask("harbor", "");
    await e.store.save(other);
    const otherID = other.agents[0].id;
    await send(e, "a");
    const p1 = e.cli.last();
    await e.m.send(otherID, "b", []);
    const p2 = e.cli.last();

    // p1 の op を、終わらない stop で塞ぐ
    const release = p1.holdStop();
    const stopping = e.m.stop(e.id);
    await e.watch.until("p1 の stop", () => p1.stops() === 1);

    e.m.killAll();
    expect(p1.kills()).toBe(1);
    expect(p2.kills()).toBe(1);

    release();
    await stopping;
  });

  test("killAll は 1 つの kill が投げても、残りを kill し、投げない", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv("");
      const other = newTask("harbor", "");
      await e.store.save(other);
      const otherID = other.agents[0].id;
      await send(e, "a");
      const p1 = e.cli.last();
      await e.m.send(otherID, "b", []);
      const p2 = e.cli.last();
      p1.failKill(new Error("止められない"));

      expect(() => e.m.killAll()).not.toThrow();
      expect(p1.kills()).toBe(1);
      expect(p2.kills()).toBe(1);
      expect(logged).toHaveBeenCalledWith("エージェントを止められません", {
        agent: e.id.toString(),
        err: "止められない",
      });
    } finally {
      logged.mockRestore();
    }
  });

  test("killAll は起動していないエージェントでは何もしない", async () => {
    const e = newEnv("");
    // 一度も起動していない(状態を読むと Session だけができる)
    expect(e.m.status(e.id) === "stopped").toBe(true);
    expect(() => e.m.killAll()).not.toThrow();
    expect(e.cli.starts()).toHaveLength(0);

    // 起動して止めたあと(proc が外れたあと)も何もしない
    await send(e, "a");
    const p = e.cli.last();
    await e.m.stop(e.id);
    await waitStatus(e, "stopped");
    e.m.killAll();
    expect(p.kills()).toBe(0);
  });
});

// リードの会話は buildLead で組む: 利用者がエージェントに書いた文の写しは出ない。
describe("TestTimelineOfLead", () => {
  test("TimelineOfLead", async () => {
    const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
    const name = task.newName("fix-login");
    const o = agent.newLead(agent.newID(), task.dirFor(ws, name));
    const tk = task.createWithLead(task.newID(), ws, name, o, []).with({ agents: [newTask("tsumugi", "").agents[0]] });
    const e = newEnvWith(tk);
    for (const ev of [
      timelinetest.event({ kind: "message", role: "user", to: "tsumugi", text: "止めて" }),
      timelinetest.event({ kind: "message", role: "user", text: "まとめて" }),
    ]) {
      await e.tl.append(o.id, ev);
    }
    const items = timelinetest.open(await e.m.timeline(o.id));
    // 写しは出ず、利用者の発言だけが残るはず
    expect(items.length).toBe(1);
    expect(items[0].text).toBe("まとめて");
  });
});

// タスクを閉じたあとに画面が取り直しても、消えたエージェントの会話は空で返す(記録も消えているので、エラーの画面を出さない)。
describe("TestTimelineOfRemovedAgentIsEmpty", () => {
  test("TimelineOfRemovedAgentIsEmpty", async () => {
    const e = newEnv("");
    expect(await e.m.timeline(agent.newID())).toEqual([]);
  });
});

// 起動したプロセスが知らせた一覧から、入力欄で使えるものだけを返し、知らせた一覧はそのまま最後の一覧として残す。
describe("TestCommandsFromOwnProcess", () => {
  test("CommandsFromOwnProcess", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().emitCommands(commands("compact", "doctor"));

    await waitCommands(e, commands("compact"));
    await waitFor(
      e,
      "saved",
      () => JSON.stringify(e.cmds.saved("claude")) === JSON.stringify(commands("compact", "doctor")),
    );
  });
});

// まだ起動していないエージェントは、最後に取れた一覧を返す。
describe("TestCommandsFallBackToLast", () => {
  test("CommandsFallBackToLast", async () => {
    const e = newEnv("");
    await e.cmds.saveLast("claude", commands("review-skill"));
    // 最後の一覧を返すはず
    expect(await e.m.commands(e.id)).toEqual(commands("review-skill"));
  });
});

// 止めたあとも自分の一覧を返す。別のエージェントがあとで別の一覧を保存しても、自分のものが先。
describe("TestCommandsKeepAfterStop", () => {
  test("CommandsKeepAfterStop", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().emitCommands(commands("compact"));
    await waitCommands(e, commands("compact"));

    await e.m.stop(e.id);
    await e.cmds.saveLast("claude", commands("other"));
    // 自分の一覧を返すはず
    expect(await e.m.commands(e.id)).toEqual(commands("compact"));
  });
});

// 最後の一覧を読めなくても、エラーにせず空で返す。
describe("TestCommandsEmptyWhenStoreBroken", () => {
  test("CommandsEmptyWhenStoreBroken", async () => {
    const e = newEnv("");
    e.cmds.failLast(new Error("broken"));
    // 読めなかったことはログに残す(出力には出さない)
    const logged = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await e.m.commands(e.id)).toEqual([]);
      expect(logged).toHaveBeenCalledWith("最後のコマンドの一覧を読めません", {
        agent: e.id.toString(),
        err: "broken",
      });
    } finally {
      logged.mockRestore();
    }
  });
});

// 一覧を知らせずにプロセスが終わっても、見張りは終わり、最後の一覧を返す。
describe("TestCommandsWatcherEndsWithoutList", () => {
  test("CommandsWatcherEndsWithoutList", async () => {
    const e = newEnv("");
    await e.cmds.saveLast("claude", commands("review-skill"));
    await send(e, "hello");
    e.cli.last().close();
    await waitStatus(e, "stopped");

    // 最後の一覧を返すはず
    expect(await e.m.commands(e.id)).toEqual(commands("review-skill"));
  });
});

// waitStarting は、起動の途中(start で待たされている)まで進んだのを待つ。
function waitStarting(e: Env): Promise<void> {
  return waitStatus(e, "starting");
}

// 設計の Review Focus 1〜5。
describe("Review Focus", () => {
  // 1. 起動の途中で 2 通続けて送る → claude は 1 つだけ起動し、2 通とも送った順に届く
  test("起動の途中で 2 通続けて送ると、1 つだけ起動して送った順に届く", async () => {
    const e = newEnv("");
    const release = e.cli.holdStart();
    const first = e.m.send(e.id, "一つ目", []);
    const second = e.m.send(e.id, "二つ目", []);
    await waitStarting(e);
    release();
    await Promise.all([first, second]);

    expect(e.cli.starts().length).toBe(1);
    expect(e.cli.last().sent()).toEqual(["一つ目", "二つ目"]);
    expect((await events(e)).map((ev) => ev.text)).toEqual(["一つ目", "二つ目"]);
  });

  // 2. ターンの途中で落ちる → 待ちに戻り、送っていなかった分は溜め置きに残り、次に送ると resume で起き直して届く
  test("ターンの途中で落ちると止まった状態に戻り、溜めた分は次に resume で起き直して届く", async () => {
    const e = newEnv("");
    await send(e, "hello");
    const p = e.cli.last();
    p.emit(timelinetest.event({ kind: "session", at: now, sessionID: "s1" }));
    await waitFor(e, "session saved", async () => {
      const sid = (await e.store.findByAgent(e.id)).agent(e.id).session();
      return sid !== undefined;
    });
    p.emit(timelinetest.event({ kind: "tool_use", at: now, toolUseID: "t1", toolName: "Read" }));
    await waitFor(e, "tool_use saved", async () => (await events(e)).length === 2);
    // 動いているあいだに届けたが、送るのに失敗した知らせ(溜め置きに残る)
    p.failSend(0, new Error("broken pipe"));
    const err = await e.m
      .deliver(
        e.id,
        timelinetest.event({
          kind: "message",
          at: now,
          role: "user",
          from: timeline.fromApp,
          text: "知らせ",
        }),
      )
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(QueuedError);
    p.close();
    await waitStatus(e, "stopped");
    expect((await queued(e)).map((ev) => ev.text)).toEqual(["知らせ"]);

    await send(e, "again");
    const starts = e.cli.starts();
    expect(starts.length).toBe(2);
    expect(starts[1].resume?.toString()).toBe("s1");
    expect(e.cli.last().sent()).toEqual(["［tsumugi アプリより］知らせ", "again"]);
    expect(await queued(e)).toEqual([]);
  });

  // 3. session_lost → 続く error は時系列に出ず、セッション ID を消して、resume なしで 1 回だけ起き直す
  test("セッションが無ければ、続くエラーを出さずに ID を消し、resume なしで 1 回だけ起き直す", async () => {
    const e = newEnv("gone");
    await send(e, "hello");
    const p = e.cli.last();
    p.emit(timelinetest.event({ kind: "session_lost", at: now }));
    p.emit(timelinetest.event({ kind: "error", at: now, text: "claude が終了しました（コード 1）" }));
    p.close();
    await waitFor(e, "resent", () => e.cli.starts().length === 2 && e.cli.last().sent().length === 2);
    await settle();

    expect(e.cli.starts().length).toBe(2);
    expect(e.cli.starts()[1].resume).toBeUndefined();
    const sid = (await e.store.findByAgent(e.id)).agent(e.id).session();
    expect(sid).toBeUndefined();
    const kinds = (await events(e)).map((ev) => ev.kind);
    expect(kinds).not.toContain("error");
    expect(kinds).not.toContain("session_lost");
    expect(describeEvents(e.rec.events())).not.toContain("event:error");
    expect(describeEvents(e.rec.events())).not.toContain("event:session_lost");
  });

  // 4. 起動の途中で止める・引退させる → 起動が終わったあと claude が残らず、状態は止めた側の値になる
  test("起動の途中で止めると、起動が終わったあとに止まり、状態は stopped になる", async () => {
    const e = newEnv("");
    const release = e.cli.holdStart();
    const sending = e.m.send(e.id, "hello", []);
    await waitStarting(e);
    const stopping = e.m.stop(e.id);
    release();
    await Promise.all([sending, stopping]);

    expect(e.cli.last().stops()).toBe(1);
    expect(e.m.status(e.id) === "stopped").toBe(true);
  });

  test("起動の途中で引退させると、起動が終わったあとに止まり、以後は断る", async () => {
    const e = newEnv("");
    const release = e.cli.holdStart();
    const sending = e.m.send(e.id, "hello", []);
    await waitStarting(e);
    const retiring = e.m.retire(e.id);
    release();
    await Promise.all([sending, retiring]);

    expect(e.cli.last().stops()).toBe(1);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    const err = e.m.send(e.id, "もう一度", []);
    await expect(err).rejects.toBeInstanceOf(ConflictError);
    await expect(err).rejects.toThrow("いまの状態ではできません: 削除中かアーカイブ済みのタスクです");
    expect(e.cli.starts().length).toBe(1);
  });

  // 5. 止まったあとに答える・同じ確認に 2 回答える → 落ちず、NotFound のエラーが返り、「答えた」は 1 回だけ
  test("止まったあとに許可確認に答えると NotFound になり、何も記録しない", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    await e.m.stop(e.id);

    await expect(e.m.respondPermission(e.id, "r1", true)).rejects.toBeInstanceOf(NotFoundError);
    await expect(e.m.answerQuestion(e.id, "r1", new Map([["x", "y"]]))).rejects.toBeInstanceOf(NotFoundError);
    expect(p.responses().length).toBe(0);
    const { saved } = await resolvedEvents(e, "r1");
    expect(saved.map((ev) => ev.outcome)).toEqual(["expired"]);
  });

  test("同じ確認に 2 回続けて答えると、2 回目は NotFound で、答えたのは 1 回だけ", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");

    const results = await Promise.allSettled([
      e.m.respondPermission(e.id, "r1", true),
      e.m.respondPermission(e.id, "r1", false),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("rejected");
    if (results[1].status === "rejected") expect(results[1].reason).toBeInstanceOf(NotFoundError);
    expect(p.responses().length).toBe(1);
    const { saved, published } = await resolvedEvents(e, "r1");
    expect(saved.map((ev) => ev.outcome)).toEqual(["allow"]);
    expect(published.length).toBe(1);
  });
});

// entry.mu の区間が、待つあいだに割り込まれないことを確かめる(backend-architecture の「順番待ち(Serial)」)。
describe("順番待ち", () => {
  // handle が turn_end の保存を待っているあいだに、届けたメッセージの advance が状態を進めても、
  // handle の idle で上書きしない(advance は handle の終わりを待つ)
  test("記録の保存を待つあいだに、送る前の状態の進みが割り込まない", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();
    const releaseList = e.box.holdList();
    const delivering = e.m.deliver(e.id, fromEvent("orchestrator", "指示"));
    await waitFor(e, "list held", () => e.box.listsWaiting() === 1);
    const releaseAppend = e.tl.holdAppend((ev) => ev.kind === "turn_end");
    p.emit(turnEnd());
    await waitFor(e, "turn_end held", () => e.tl.appendsWaiting() === 1);
    releaseList();
    await settle();
    releaseAppend();
    await delivering;

    expect(e.m.status(e.id) === "working").toBe(true);
    expect(describeEvents(e.rec.events()).slice(-3)).toEqual(["event:turn_end", "status:idle", "status:working"]);
  });

  // timeline は記録と待ちの一覧を同じ時点で見る(handle が記録を書き終えて待ちに足す前に、読み込まない)
  test("許可確認の保存を待つあいだに、会話を組んでも待ちと食い違わない", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p = e.cli.last();
    const release = e.tl.holdAppend((ev) => ev.kind === "permission_request");
    p.emit(permissionEvent("r1"));
    await waitFor(e, "permission held", () => e.tl.appendsWaiting() === 1);
    const items = e.m.timeline(e.id);
    await settle();
    release();

    const it = timelinetest.open(await items).find((it) => it.kind === "permission" && it.requestID === "r1");
    expect(it?.permission).toBe("pending");
  });

  // ensureStarted は動いているプロセスを mu の中で見る。プロセスが終わり、exited が mu を持って許可確認の無効を
  // 保存しているあいだに送っても、終わったプロセスを掴まず、exited が proc を外すのを待ってから起動し直す
  test("終わったプロセスの片づけを待つあいだに送っても、終わったプロセスに送らず起動し直す", async () => {
    const e = newEnv("");
    await send(e, "push");
    const p1 = e.cli.last();
    p1.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    // 送る側を、requeueLost を過ぎたあとの find で止める
    const releaseFind = e.store.holdFind();
    const sending = e.m.send(e.id, "again", []);
    await waitFor(e, "find held", () => e.store.findsWaiting() === 1);
    // exited を、mu を持ったまま無効の記録の保存で止める(まだ proc を外していない)
    const releaseAppend = e.tl.holdAppend((ev) => ev.kind === "permission_resolved");
    p1.close();
    await waitFor(e, "expiry held", () => e.tl.appendsWaiting() === 1);
    releaseFind();
    await settle();
    releaseAppend();
    await sending;

    expect(e.cli.starts().length).toBe(2);
    expect(p1.sent()).toEqual(["push"]);
    expect(e.cli.last()).not.toBe(p1);
    expect(e.cli.last().sent()).toEqual(["again"]);
  });
});

// 道具はアプリの中で動くので、stopAll のあとは Manager が起動を断る(ensureStarted で closing を見る)。
describe("stopAll のあとは起動しない", () => {
  test("send は conflict、deliver は溜めて QueuedError で、どちらも起動しない", async () => {
    const e = newEnv("");
    await e.m.stopAll();
    await expect(send(e, "a")).rejects.toThrow(new ConflictError("アプリを終了しています"));
    const err = await e.m.deliver(e.id, fromEvent("orchestrator", "指示")).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(QueuedError);
    expect((err as QueuedError).cause).toBeInstanceOf(ConflictError);
    expect(e.cli.starts()).toHaveLength(0);
    expect(e.m.status(e.id) === "stopped").toBe(true);
  });

  test("stop のうしろに積まれた send は、止めたあとで起動し直さない", async () => {
    const e = newEnv("");
    await send(e, "a");
    expect(e.cli.starts()).toHaveLength(1);
    const stopping = e.m.stopAll();
    // stopAll が積んだ stop のうしろに積む
    const late = send(e, "b").catch((x: unknown) => x);
    await stopping;
    expect(await late).toBeInstanceOf(ConflictError);
    expect(e.cli.starts()).toHaveLength(1);
    expect(e.cli.last().stops()).toBe(1);
  });
});

// --- 使用率 ---

const plan = new usage.Plan({
  windows: [new usage.Window({ minutes: 300, percent: 42 })],
  takenAt: now,
});

const claudeOnly = (p: usage.Plan): usage.Plans => new Map([["claude", p]]);

// 動いているプロセスが無いときは、使用率を取るためだけに claude を一時的に起動して問い合わせる。
const newerPlan = () =>
  new usage.Plan({
    windows: [new usage.Window({ minutes: 300, percent: 50 })],
    takenAt: new Date(now.getTime() + 1000),
  });
describe("TestPlanUsageProbesWithoutRunningProcess", () => {
  test("動いているプロセスが無ければ、一時的な問い合わせで取れた値を返して覚える", async () => {
    const e = newEnv("");
    e.cli.setPlanUsage(plan);
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
    expect(e.cli.planProbes()).toEqual([probeSpec]);
    // 覚えているので、取れなくなっても前の値を返す
    e.cli.setPlanUsage(undefined);
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
  });

  test("動いているプロセスから取れたら、一時的な問い合わせはしない", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().setPlanUsage(plan);
    await e.m.planUsage();
    expect(e.cli.planProbes()).toEqual([]);
  });

  test("動いているプロセスが断ったら、一時的な問い合わせはせず、覚えている値を返す", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().setPlanUsage(plan);
    await e.m.planUsage();
    // 断るようになった(API キーの契約など)。一時的な claude で聞いても同じなので起こさない
    e.cli.last().setPlanUsage(undefined);
    e.cli.setPlanUsage(newerPlan());
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
    expect(e.cli.planProbes()).toEqual([]);
  });

  test("ほかの AI のプロセスには聞かず、動いていないものとして一時的に問い合わせる", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().ai = "openai";
    e.cli.last().setPlanUsage(newerPlan());
    e.cli.setPlanUsage(plan);
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
    expect(e.cli.planProbes()).toHaveLength(1);
  });

  test("並べて呼んでも、一時的な問い合わせは 1 回で、結果を分け合う", async () => {
    const e = newEnv("");
    e.cli.setPlanUsage(plan);
    const got = await Promise.all([e.m.planUsage(), e.m.planUsage()]);
    expect(got).toEqual([claudeOnly(plan), claudeOnly(plan)]);
    expect(e.cli.planProbes()).toHaveLength(1);
    // 終わったあとの呼び出しは、また問い合わせる
    await e.m.planUsage();
    expect(e.cli.planProbes()).toHaveLength(2);
  });

  test("stopAll のあとは、一時的な問い合わせをしない", async () => {
    const e = newEnv("");
    e.cli.setPlanUsage(plan);
    await e.m.stopAll();
    expect(await e.m.planUsage()).toEqual(new Map());
    expect(e.cli.planProbes()).toEqual([]);
  });

  test("一時的な問い合わせの途中に stopAll が来たら取り消し、止め終わるまで待つ", async () => {
    const e = newEnv("");
    e.cli.setPlanUsage(plan);
    const release = e.cli.holdPlanUsage();
    const asking = e.m.planUsage();
    await waitFor(e, "一時的な問い合わせ", () => e.cli.planProbes().length === 1);
    let stopped = false;
    const stopping = e.m.stopAll().then(() => {
      stopped = true;
    });
    const sig = e.cli.planProbeSignals()[0];
    expect(sig?.aborted).toBe(true);
    // 問い合わせ(claude の停止)が終わるまで、stopAll は終わらない
    await settle();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    // 取り消した問い合わせは投げずに、覚えている値(まだ無い)を返す
    expect(await asking).toEqual(new Map());
  });

  test("一時的な問い合わせの途中に killAll が来たら取り消す", async () => {
    const e = newEnv("");
    const release = e.cli.holdPlanUsage();
    const asking = e.m.planUsage();
    await waitFor(e, "一時的な問い合わせ", () => e.cli.planProbes().length === 1);
    e.m.killAll();
    expect(e.cli.planProbeSignals()[0]?.aborted).toBe(true);
    release();
    expect(await asking).toEqual(new Map());
  });

  test("一時的な問い合わせで取れなければ、覚えている値を返す", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().setPlanUsage(plan);
    await e.m.planUsage();
    await e.m.stop(e.id);
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
    expect(e.cli.planProbes()).toHaveLength(1);
  });
});

describe("TestContextUsageKeepsLastAfterStop", () => {
  test("ContextUsageKeepsLastAfterStop", async () => {
    const e = newEnv("");
    await send(e, "hello");
    const ctx = new usage.Context({ percent: 42, tokens: 84000, maxTokens: 200000 });
    e.cli.last().setContextUsage(ctx);
    expect(await e.m.contextUsage(e.id)).toEqual(ctx);
    await e.m.stop(e.id);
    const got = await e.m.contextUsage(e.id);
    expect(got?.percent).toBe(42);
  });
});

describe("TestActivities", () => {
  test("動いているプロセスの値を返し、変わったら知らせ、止まったら空にする", async () => {
    const e = newEnv("");
    expect(e.m.activities(e.id)).toEqual([]);
    await send(e, "hello");
    const running = {
      id: "t1",
      kind: "job",
      description: "テスト",
      detail: "bun test",
      background: false,
    } as const;
    e.cli.last().setActivities([running]);
    expect(e.m.activities(e.id)).toEqual([running]);
    expect(e.rec.events().at(-1)).toEqual({ type: "AgentActivitiesChanged", agent: e.id });
    await e.m.stop(e.id);
    expect(e.m.activities(e.id)).toEqual([]);
  });
});

describe("TestContextUsagePersists", () => {
  const ctx = new usage.Context({ percent: 42, tokens: 84000, maxTokens: 200000 });

  test("取れたら保存し、起動し直した Manager が保存した値を返す", async () => {
    const tk = newTask("tsumugi", "");
    const e = newEnvWith(tk);
    await send(e, "hello");
    e.cli.last().setContextUsage(ctx);
    await e.m.contextUsage(e.id);
    expect(e.ctxs.stored(e.id)).toEqual(ctx);

    const restarted = newEnvWith(tk, e.ctxs);
    expect(await restarted.m.contextUsage(restarted.id)).toEqual(ctx);
    // 問い合わせのために claude を起こさない
    expect(restarted.cli.starts()).toHaveLength(0);
  });

  test("保存に失敗しても、取れた値を返してログに残す", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv("");
      await send(e, "hello");
      e.cli.last().setContextUsage(ctx);
      e.ctxs.failSave(new Error("書けない"));
      expect(await e.m.contextUsage(e.id)).toEqual(ctx);
      expect(logged).toHaveBeenCalledWith("コンテキストの使用率を保存できません", {
        agent: e.id.toString(),
        err: "書けない",
      });
    } finally {
      logged.mockRestore();
    }
  });

  test("問い合わせの途中で引退したら、取れた値を保存しない", async () => {
    const e = newEnv("");
    await send(e, "hello");
    const p = e.cli.last();
    p.setContextUsage(ctx);
    const release = p.holdContextUsage();
    const asking = e.m.contextUsage(e.id);
    await waitFor(e, "問い合わせ", () => p.contextAsks() === 1);
    const retiring = e.m.retire(e.id);
    await waitFor(e, "停止", () => p.stops() === 1);
    release();
    await Promise.all([asking, retiring]);
    expect(e.ctxs.stored(e.id)).toBeUndefined();
  });

  test("手元に値があって問い合わせで取れないときは、保存した値を読まない", async () => {
    const e = newEnv("");
    await send(e, "hello");
    e.cli.last().setContextUsage(ctx);
    await e.m.contextUsage(e.id);
    e.cli.last().setContextUsage(undefined);
    expect(await e.m.contextUsage(e.id)).toEqual(ctx);
    expect(e.ctxs.lastCalls()).toBe(0);
  });

  test("保存した値を読めなければ undefined でログに残す", async () => {
    const logged = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const e = newEnv("");
      e.ctxs.failLast(new Error("壊れている"));
      expect(await e.m.contextUsage(e.id)).toBeUndefined();
      expect(logged).toHaveBeenCalledWith("保存したコンテキストの使用率を読めません", {
        agent: e.id.toString(),
        err: "壊れている",
      });
    } finally {
      logged.mockRestore();
    }
  });
});

describe("TestRefreshSandbox", () => {
  const scope = (p: string): sandbox.Scope => ({ allowWrite: [fspathtest.abs(p)], denyWrite: [], denyRead: [] });

  test("動いていれば、いまのタスクで組み直した範囲を送る", async () => {
    const e = newEnv("");
    e.setSandbox(scope("/ws/a"));
    await send(e, "hello");
    e.setSandbox(scope("/ws/b"));
    await e.m.refreshSandbox(e.id);
    expect(e.cli.last().sandboxes()).toEqual([scope("/ws/b")]);
  });

  test("動いていなければ起動しない", async () => {
    const e = newEnv("");
    e.setSandbox(scope("/ws/a"));
    await e.m.refreshSandbox(e.id);
    expect(e.cli.starts()).toHaveLength(0);
  });

  test("範囲が無ければ送らない", async () => {
    const e = newEnv("");
    await send(e, "hello");
    await e.m.refreshSandbox(e.id);
    expect(e.cli.last().sandboxes()).toEqual([]);
  });

  test("閉じている途中なら送らない", async () => {
    const e = newEnv("");
    e.setSandbox(scope("/ws/a"));
    await send(e, "hello");
    const p = e.cli.last();
    const release = p.holdStop();
    const retiring = e.m.retire(e.id);
    await waitFor(e, "停止", () => p.stops() === 1);
    await e.m.refreshSandbox(e.id);
    release();
    await retiring;
    expect(p.sandboxes()).toEqual([]);
  });

  test("指定を組めなければログに残し、投げない", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv("");
      e.setSandbox(scope("/ws/a"));
      await send(e, "hello");
      e.failSpec(new Error("読めない"));
      await e.m.refreshSandbox(e.id);
      expect(e.cli.last().sandboxes()).toEqual([]);
      expect(logged).toHaveBeenCalledWith("サンドボックスの範囲を送り直せません", {
        agent: e.id.toString(),
        err: "読めない",
      });
    } finally {
      logged.mockRestore();
    }
  });

  test("送れなければログに残し、投げない", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv("");
      e.setSandbox(scope("/ws/a"));
      await send(e, "hello");
      e.cli.last().failApplySandbox(new Error("届かない"));
      await e.m.refreshSandbox(e.id);
      expect(logged).toHaveBeenCalledWith("サンドボックスの範囲を送り直せません", {
        agent: e.id.toString(),
        err: "届かない",
      });
    } finally {
      logged.mockRestore();
    }
  });

  test("並べて呼んでも、あとから組んだ範囲をあとに送る", async () => {
    const e = newEnv("");
    e.setSandbox(scope("/ws/a"));
    await send(e, "hello");
    const p = e.cli.last();
    const release = p.holdApplySandbox();
    const first = e.m.refreshSandbox(e.id);
    await waitFor(e, "1 回目を送る", () => p.sandboxes().length === 1);
    e.setSandbox(scope("/ws/b"));
    const second = e.m.refreshSandbox(e.id);
    await settle();
    // 1 回目が届くまで、2 回目は組みも送りもしない
    expect(p.sandboxes()).toEqual([scope("/ws/a")]);
    release();
    await Promise.all([first, second]);
    expect(p.sandboxes()).toEqual([scope("/ws/a"), scope("/ws/b")]);
  });
});

describe("TestContextUsageUnknown", () => {
  test("ContextUsageUnknown", async () => {
    const e = newEnv("");
    expect(await e.m.contextUsage(e.id)).toBeUndefined();
  });
});

describe("TestPlanUsageKeepsNewer", () => {
  test("PlanUsageKeepsNewer", async () => {
    const e = newEnv("");
    await send(e, "hello");
    const newer = new usage.Plan({
      windows: [new usage.Window({ minutes: 300, percent: 50 })],
      takenAt: new Date(now.getTime() + 1000),
    });
    e.cli.last().setPlanUsage(newer);
    await e.m.planUsage();
    // 遅れて返った、前に取った値では上書きしない
    e.cli.last().setPlanUsage(plan);
    expect(await e.m.planUsage()).toEqual(claudeOnly(plan));
    await e.m.stop(e.id);
    expect(await e.m.planUsage()).toEqual(claudeOnly(newer));
  });
});

// 引退の印はアプリを開き直すと消えるので、保存したアーカイブの印だけで断ることを確かめる
describe("アーカイブしたタスク", () => {
  test("送信も知らせも断り、起動も記録もしない", async () => {
    const e = newEnvWith(newTask("tsumugi", "s1").archive());
    const ev = fromEvent("lead", "続けて");
    for (const p of [e.m.send(e.id, "hello", []), e.m.deliver(e.id, ev), e.m.enqueue(e.id, ev)]) {
      await expect(p).rejects.toThrow("いまの状態ではできません: アーカイブ済みのタスクです");
    }
    expect(e.cli.starts()).toEqual([]);
    expect(await events(e)).toEqual([]);
    expect(await queued(e)).toEqual([]);
  });
});

describe("notify", () => {
  const notices = async (e: Env) =>
    (await e.m.timeline(e.id)).filter((it) => it.kind === "message" && it.from === timeline.fromAppToUser);

  test("会話に残して発行するだけで、エージェントを起動せず、溜め置きにも入れない", async () => {
    const e = newEnv("");
    await e.m.notify(e.id, "自動で Claude を選びました（優先する AI）");
    expect(await notices(e)).toMatchObject([{ text: "自動で Claude を選びました（優先する AI）" }]);
    expect(e.cli.starts()).toHaveLength(0);
    await send(e, "hello");
    expect(JSON.stringify(e.cli.last().sent())).not.toContain("自動で");
  });

  test("閉じたあとなら残さない", async () => {
    const e = newEnv("");
    await e.m.retire(e.id);
    await e.m.notify(e.id, "x");
    expect(await notices(e)).toEqual([]);
  });
});
