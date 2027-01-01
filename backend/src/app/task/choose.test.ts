import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as task from "../../domain/task/task";
import { createdTask, newEnv, opus } from "./helpers.test";

const opusWith = (effort: model.Effort) => new model.Choice({ ai: "claude", model: opus.id, effort });
const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
const notYet = "いまの状態ではできません: OpenAI はまだ使えません";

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

  test("OpenAI はまだ断り、保存しない", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const id = tk.members()[0]?.id ?? agent.newID();
    const err = await e.svc.chooseModel(id, openai).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(notYet);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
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

  test("OpenAI はまだ断る", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    await expect(e.svc.chooseSpawnModel(tk.id, openai)).rejects.toThrow(notYet);
  });
});
