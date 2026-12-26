import { describe, expect, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import { at, caught, message, newAgent, newEnv, now, orchestratorOf, soloTask, teamTask } from "./helpers.test";

// noticeWant は、ソロから移したときに元のエージェントへ溜める知らせの本文。
const noticeWant =
  "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
  "報告と質問は `ws_msg`（宛先 `lead`）で送ってください。今の作業は、そのまま続けてください。";

// migratedTask はソロの stratus のタスクを移したあとの形(リードと、元のエージェント 1 体)。
function migratedTask(): task.Task {
  return teamTask().with({ agents: [newAgent("stratus")] });
}

// soloTalk はソロのあいだの stratus の記録。要約には利用者とエージェントの発言だけが入る。
function soloTalk(): timeline.Event[] {
  return [
    new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleUser, text: "直して", at: now }),
    new timeline.Event({ kind: timeline.kindToolUse, toolUseID: "tu1", toolName: "Bash", at: now }),
    new timeline.Event({ kind: timeline.kindMessage, role: timeline.roleAssistant, text: "直しました", at: now }),
  ];
}

describe("TestMigrateSoloQueuesHandoff", () => {
  test("知らせと引き継ぎを溜め、起動しない", async () => {
    const tk = migratedTask();
    const st = at(tk.agents, 0);
    const e = newEnv(tk);
    e.timeline.events.set(st.id.toString(), soloTalk());

    await e.svc.queueHandoff(tk);
    // deliver と send は呼ばない(起動しない)
    expect(e.log.methods()).toEqual(["Enqueue", "Enqueue"]);
    const calls = e.log.calls();
    // ① 元のエージェントへの知らせ
    expect(at(calls, 0).agent).toEqual(st.id);
    expect(at(calls, 0).event).toEqual(message(timeline.fromApp, "", noticeWant));
    // ② リードへの引き継ぎ(ws_ls の文と、ソロの会話の要約)
    const handoff =
      "このタスクは、ソロ（利用者とエージェント stratus の直接の会話）から、オーケストレーターのいるタスクになりました。" +
      "stratus はそのまま動いていて、あなたの配下に入ります。stratus への指示は `ws_msg` で送ってください（`ws_spawn` で作り直さない）。\n" +
      "\n" +
      "## 今のエージェント（ws_ls の結果）\n" +
      "stratus: リポ " +
      fspathtest.path("/ghq/github.com/kukv/stratus") +
      "、ブランチ fix-login、状態 stopped\n" +
      "\n" +
      "## これまでの利用者と stratus の会話（メッセージの本文だけ）\n" +
      "【利用者】\n直して\n\n【stratus】\n直しました\n" +
      "\n" +
      "利用者の指示を待ってください。";
    expect(at(calls, 1).agent).toEqual(orchestratorOf(tk).id);
    expect(at(calls, 1).event).toEqual(message(timeline.fromApp, "", handoff));
  });

  test("溜められなければ、そのまま投げる", async () => {
    const tk = migratedTask();
    const e = newEnv(tk);
    const boom = new Error("書けません");
    e.sessions.enqueueErr = boom;
    await expect(e.svc.queueHandoff(tk)).rejects.toBe(boom);
    expect(e.log.methods()).toEqual(["Enqueue"]);
  });

  test("要約に使う記録を読めなければ、引き継ぎを溜めずに投げる", async () => {
    const tk = migratedTask();
    const e = newEnv(tk);
    const boom = new Error("読めません");
    e.timeline.err = boom;
    await expect(e.svc.queueHandoff(tk)).rejects.toBe(boom);
    expect(e.log.methods()).toEqual(["Enqueue"]);
  });
});

// 移したばかりのタスク(リードがいて、エージェントは 1 体)でなければ、何も溜めずに断る。
describe("TestQueueHandoffRejectsNonMigratedTask", () => {
  const cases: [string, task.Task][] = [
    ["ソロ", soloTask()],
    ["エージェントが 2 体", teamTask()],
    ["エージェントがいない", migratedTask().with({ agents: [] })],
  ];
  for (const [name, tk] of cases) {
    test(name, async () => {
      const e = newEnv(tk);
      const err = await caught(e.svc.queueHandoff(tk));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        "いまの状態ではできません: ソロから移したばかりのタスク（リードと、エージェント 1 体）ではないので、引き継げません",
      );
      expect(e.log.calls()).toEqual([]);
    });
  }
});
