import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import { createdTask, type Env, fixLogin, newEnv, opus, title } from "./helpers.test";

const opusWith = (effort: model.Effort) => new model.Choice({ ai: "claude", model: opus.id, effort });
const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
const off = "いまの状態ではできません: OpenAI はオフです。設定でオンにすると使えます";

describe("chooseModel", () => {
  test("そのメンバーだけの選択を保存して TaskChanged を出す。モデルが対応しないエフォートは既定に戻す", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const lead = tk.members()[0];
    if (lead === undefined) throw new Error("リードがいません");
    await e.svc.chooseModel(lead.id, opusWith("max"));
    const got = await e.tasks.find(tk.id);
    expect(got.agent(lead.id).choice).toEqual(opusWith(""));
    expect(got.spawnChoice).toEqual(model.defaultChoice);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });

  test("無いエージェントは NotFoundError", async () => {
    const e = newEnv();
    await expect(e.svc.chooseModel(agent.newID(), model.defaultChoice)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("オフの AI は断り、保存しない", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const id = tk.members()[0]?.id ?? agent.newID();
    const err = await e.svc.chooseModel(id, openai).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(off);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
  });
});

describe("AI の切り替え", () => {
  const def = settings.defaultAISettings;
  // OpenAI で始めるつもりの会話を、Claude に変える
  const openaiLead = async (e: Env) => {
    e.settings.ai = settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true }, lead: openai });
    const tk = await createdTask(e);
    const lead = tk.members()[0];
    if (lead === undefined) throw new Error("リードがいません");
    return { tk, lead };
  };

  test("始まっていなければ、送信と重ならないように変える", async () => {
    const e = newEnv();
    const { tk, lead } = await openaiLead(e);
    expect(lead.choice).toEqual(openai);
    await e.svc.chooseModel(lead.id, opusWith("high"));
    expect((await e.tasks.find(tk.id)).agent(lead.id).choice).toEqual(opusWith("high"));
    expect(e.talks.log).toEqual(["start", "end"]);
  });

  test("始まっていれば断り、保存しない", async () => {
    const e = newEnv();
    const { tk, lead } = await openaiLead(e);
    e.talks.current = "starting";
    const err = await e.svc.chooseModel(lead.id, opusWith("")).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: 始まった会話の AI は変えられません");
    expect(await e.tasks.find(tk.id)).toEqual(tk);
  });

  test("オフの AI は選べない", async () => {
    const e = newEnv();
    const { tk } = await openaiLead(e);
    e.settings.ai = settings.newAISettings({
      ...def,
      claude: { ...def.claude, enabled: false },
      openai: { ...def.openai, enabled: true },
    });
    await expect(e.svc.chooseSpawnModel(tk.id, model.defaultChoice)).rejects.toThrow("Claude はオフです");
  });
});

describe("タスクを作るとき", () => {
  test("設定の初期値を、リードと、これから作るエージェントに選ぶ", async () => {
    const e = newEnv();
    e.settings.ai = settings.newAISettings({
      ...settings.defaultAISettings,
      lead: opusWith("high"),
      agent: opusWith(""),
    });
    const tk = await createdTask(e);
    expect(tk.members()[0]?.choice).toEqual(opusWith("high"));
    expect(tk.spawnChoice).toEqual(opusWith(""));
  });

  test("エージェント用の AI がオフなら、git に触る前に、選び直し方を伝えて断る", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const def = settings.defaultAISettings;
    e.settings.ai = settings.newAISettings({
      ...def,
      claude: { ...def.claude, enabled: false },
      openai: { ...def.openai, enabled: true },
    });
    const want =
      "いまの状態ではできません: これから作るエージェントの AI(Claude)がオフです。利用者がリードの会話の「エージェント」のボタンで選び直すと、作れます";
    for (const act of [
      () => e.svc.requireSpawnable(tk.id, "tsumugi", fixLogin),
      () => e.svc.spawn(tk.id, "tsumugi", fixLogin, title, true),
    ]) {
      const err = await act().catch((x: unknown) => x);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(want);
    }
    expect(e.git.calls).toEqual([]);
  });
});

describe("chooseSpawnModel", () => {
  test("これから作るエージェント用の選択だけを保存して TaskChanged を出す", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    await e.svc.chooseSpawnModel(tk.id, opusWith("max"));
    expect(await e.tasks.find(tk.id)).toEqual(tk.chooseSpawn(opusWith("")));
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });

  test("無いタスクは NotFoundError", async () => {
    const e = newEnv();
    await expect(e.svc.chooseSpawnModel(task.newID(), model.defaultChoice)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("オンなら OpenAI も選べる", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const def = settings.defaultAISettings;
    e.settings.ai = settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true } });
    await e.svc.chooseSpawnModel(tk.id, openai);
    expect((await e.tasks.find(tk.id)).spawnChoice).toEqual(openai);
  });
});
