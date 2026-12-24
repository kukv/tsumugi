import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import { HandoffError } from "./handoff";
import {
  at,
  caught,
  type Env,
  message,
  newAgent,
  newEnv,
  now,
  orchestratorOf,
  queued,
  soloTask,
  teamTask,
} from "./helpers.test";

// noticeWant は、昇格したときに今のエージェントへ届く知らせの本文。
const noticeWant =
  "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
  "報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。";

// promotedTask はソロの structure のタスクを昇格したあとの形(オーケストレーターと、元のエージェント 1 体)。
function promotedTask(): task.Task {
  return teamTask().with({ agents: [newAgent("structure")] });
}

// soloTalk はソロのあいだの structure の記録。要約には利用者とエージェントの発言だけが入る。
function soloTalk(): timeline.Event[] {
  return [
    new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleUser, text: "直して", at: now }),
    new timeline.Event({ kind: timeline.kindToolUse, toolUseID: "tu1", toolName: "Bash", at: now }),
    new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleAssistant, text: "直しました", at: now }),
  ];
}

// 知らせの失敗はログに出るので、テストのあいだは console.error を黙らせて数える(Go の captureErrorLogs)。
let errLog: Mock<typeof console.error>;
beforeEach(() => {
  errLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errLog.mockRestore();
});

describe("TestHandoffOrder", () => {
  test("HandoffOrder", async () => {
    const tk = promotedTask();
    const st = at(tk.agents, 0);
    const e = newEnv(tk);
    e.sessions.statuses.set(st.id.toString(), agent.statusWorking);
    e.timeline.events.set(st.id.toString(), soloTalk());

    await e.svc.handoff(tk, "続けて");
    expect(e.log.methods()).toEqual(["Deliver", "Deliver", "Send"]);
    const calls = e.log.calls();
    // ① 今のエージェントへの知らせ
    expect(at(calls, 0).agent).toEqual(st.id);
    expect(at(calls, 0).event).toEqual(message(timeline.fromApp, "", noticeWant));
    // ② オーケストレーターへの引き継ぎ(ws_ls の文と、ソロの会話の要約)
    const handoff =
      "このタスクは、ソロ（利用者とエージェント structure の直接の会話）から、オーケストレーターのいるタスクになりました。" +
      "structure はそのまま動いていて、あなたの配下に入ります。structure への指示は `ws_msg` で送ってください（`ws_spawn` で作り直さない）。\n" +
      "\n" +
      "## 今のエージェント（ws_ls の結果）\n" +
      "structure: リポ " +
      fspathtest.path("/ghq/github.com/kukv/structure") +
      "、ブランチ fix-login、状態 working\n" +
      "\n" +
      "## これまでの利用者と structure の会話（メッセージの本文だけ）\n" +
      "【利用者】\n直して\n\n【structure】\n直しました\n" +
      "\n" +
      "利用者の指示を待ってください。";
    expect(at(calls, 1).agent).toEqual(orchestratorOf(tk).id);
    expect(at(calls, 1).event).toEqual(message(timeline.fromApp, "", handoff));
    // ③ 利用者の最初の指示
    expect(at(calls, 2).agent).toEqual(orchestratorOf(tk).id);
    expect(at(calls, 2).text).toBe("続けて");
  });
});

describe("TestHandoffNoticeByStatus", () => {
  const tk = promotedTask();
  const st = at(tk.agents, 0);

  test("停止中: 起こさずに溜める(次に起動したとき先に流れる)", async () => {
    const e = newEnv(tk);
    await e.svc.handoff(tk, "続けて");
    expect(e.log.methods()).toEqual(["Enqueue", "Deliver", "Send"]);
    const calls = e.log.calls();
    expect(at(calls, 0).agent).toEqual(st.id);
    expect(at(calls, 0).event).toEqual(message(timeline.fromApp, "", noticeWant));
    expect(at(calls, 1).event?.text).toContain(
      "structure: リポ " + fspathtest.path("/ghq/github.com/kukv/structure") + "、ブランチ fix-login、状態 stopped",
    );
  });

  for (const status of [agent.statusStarting, agent.statusIdle, agent.statusWorking, agent.statusWaiting]) {
    test(`停止中でなければ流す: ${status}`, async () => {
      const e = newEnv(tk);
      e.sessions.statuses.set(st.id.toString(), status);
      await e.svc.handoff(tk, "続けて");
      expect(e.log.methods()).toEqual(["Deliver", "Deliver", "Send"]);
      expect(at(e.log.calls(), 0).agent).toEqual(st.id);
    });
  }

  for (const first of ["", " \n\t　"]) {
    test(`最初の指示が空なら送らない: ${JSON.stringify(first)}`, async () => {
      const e = newEnv(tk);
      await e.svc.handoff(tk, first);
      expect(e.log.methods()).toEqual(["Enqueue", "Deliver"]);
    });
  }
});

// 昇格は取り消せないので、届けられなくても昇格したことは変わらない。
// 知らせの失敗はログだけ、溜まっただけなら成功、それ以外はオーケストレーターの会話で続けるよう伝える ConflictError。
describe("TestHandoffFailureAfterPromotion", () => {
  const tk = promotedTask();
  const st = at(tk.agents, 0);
  const o = orchestratorOf(tk).id;
  const boom = new Error("書けません");

  test("知らせの Deliver の失敗は、ログだけで続ける", async () => {
    const e = newEnv(tk);
    e.sessions.statuses.set(st.id.toString(), agent.statusIdle);
    e.sessions.deliverErrs.set(st.id.toString(), boom);
    await e.svc.handoff(tk, "続けて");
    expect(e.log.methods()).toEqual(["Deliver", "Deliver", "Send"]);
  });

  test("知らせの Enqueue の失敗は、ログだけで続ける", async () => {
    const e = newEnv(tk);
    e.sessions.enqueueErr = boom;
    await e.svc.handoff(tk, "続けて");
    expect(e.log.methods()).toEqual(["Enqueue", "Deliver", "Send"]);
  });

  test("引き継ぎが溜まっただけなら成功", async () => {
    // 次に起動したとき、溜まっていた分に続けて、新しく送るメッセージより先に流れる
    const e = newEnv(tk);
    e.sessions.deliverErrs.set(o.toString(), queued());
    await e.svc.handoff(tk, "続けて");
    expect(e.log.methods()).toEqual(["Enqueue", "Deliver", "Send"]);
  });

  const cases: { name: string; setup: (e: Env) => void; first: string; what: string; calls: string[] }[] = [
    {
      // 引き継ぎが届かなかったので、最初の指示も送らない(要約の無いまま利用者の文だけが届くのを防ぐ)。
      // 利用者が書き直せるよう、最初の指示も渡せなかったと伝える
      name: "引き継ぎの Deliver が記録の前に失敗",
      setup: (e) => e.sessions.deliverErrs.set(o.toString(), boom),
      first: "続けて",
      what: "引き継ぎと最初の指示",
      calls: ["Enqueue", "Deliver"],
    },
    {
      name: "引き継ぎの Deliver が記録の前に失敗(最初の指示なし)",
      setup: (e) => e.sessions.deliverErrs.set(o.toString(), boom),
      first: "",
      what: "引き継ぎ",
      calls: ["Enqueue", "Deliver"],
    },
    {
      name: "要約に使う記録を読めない",
      setup: (e) => {
        e.timeline.err = boom;
      },
      first: "続けて",
      what: "引き継ぎと最初の指示",
      calls: ["Enqueue"],
    },
    {
      name: "要約に使う記録を読めない(最初の指示なし)",
      setup: (e) => {
        e.timeline.err = boom;
      },
      first: " \n",
      what: "引き継ぎ",
      calls: ["Enqueue"],
    },
    {
      name: "最初の指示の Send が失敗",
      setup: (e) => {
        e.sessions.sendErr = boom;
      },
      first: "続けて",
      what: "最初の指示",
      calls: ["Enqueue", "Deliver", "Send"],
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const e = newEnv(tk);
      c.setup(e);
      const err = await caught(e.svc.handoff(tk, c.first));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err).toBeInstanceOf(HandoffError);
      const he = err as HandoffError;
      expect(he.cause).toBe(boom);
      expect(he.what).toBe(c.what);
      const want = `オーケストレーターは付きましたが、${c.what}を渡せませんでした。オーケストレーターの会話で、続きを指示してください`;
      expect(he.userMessage()).toBe(want);
      expect(he.message).toBe(`いまの状態ではできません: ${want}: 書けません`);
      expect(e.log.methods()).toEqual(c.calls);
    });
  }
});

// 知らせが溜まっただけ(QueuedError)は届いたものとみなしてログに残さず、本当の失敗だけを 1 回ログに残す。
describe("TestHandoffNoticeLogsOnlyRealFailures", () => {
  const tk = promotedTask();
  const st = at(tk.agents, 0);
  const boom = new Error("boom");
  const cases: { name: string; status: agent.Status; deliver?: unknown; enqueue?: unknown; want: number }[] = [
    { name: "Deliver が届いた", status: agent.statusIdle, want: 0 },
    { name: "Deliver が溜まっただけ", status: agent.statusIdle, deliver: queued(), want: 0 },
    { name: "Deliver が失敗", status: agent.statusIdle, deliver: boom, want: 1 },
    { name: "Enqueue が溜めた", status: agent.statusStopped, want: 0 },
    { name: "Enqueue が失敗", status: agent.statusStopped, enqueue: boom, want: 1 },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const e = newEnv(tk);
      e.sessions.statuses.set(st.id.toString(), c.status);
      e.sessions.deliverErrs.set(st.id.toString(), c.deliver);
      e.sessions.enqueueErr = c.enqueue;
      await e.svc.handoff(tk, "続けて");
      expect(errLog).toHaveBeenCalledTimes(c.want);
      if (c.want > 0) {
        expect(errLog.mock.calls[0]).toEqual([
          "昇格したことをエージェントに知らせられません",
          { agent: st.id.toString(), err: "boom" },
        ]);
      }
    });
  }
});

// 昇格したタスク(オーケストレーターがいて、エージェントは 1 体)でなければ、誰にも何も届けずに断る。
describe("TestHandoffRejectsNonPromotedTask", () => {
  const cases: [string, task.Task][] = [
    ["ソロ", soloTask()],
    ["エージェントが 2 体", teamTask()],
    ["エージェントがいない", promotedTask().with({ agents: [] })],
  ];
  for (const [name, tk] of cases) {
    test(name, async () => {
      const e = newEnv(tk);
      const err = await caught(e.svc.handoff(tk, "続けて"));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        "いまの状態ではできません: 昇格したばかりのタスク（オーケストレーターと、エージェント 1 体）ではないので、引き継げません",
      );
      expect(e.log.calls()).toEqual([]);
    });
  }
});
