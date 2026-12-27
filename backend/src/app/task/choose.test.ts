import { expect, test } from "bun:test";
import { NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as task from "../../domain/task/task";
import { createdTask, newEnv, opus } from "./helpers.test";

test("選択を保存して TaskChanged を出す。モデルが対応しないエフォートは既定に戻す", async () => {
  const e = newEnv();
  const tk = await createdTask(e);
  await e.svc.chooseModel(tk.id, new model.Choice({ model: opus.id, effort: "max" }));
  expect((await e.tasks.find(tk.id)).choice).toEqual(new model.Choice({ model: opus.id, effort: "" }));
  expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
});

test("無いタスクは NotFoundError", async () => {
  const e = newEnv();
  await expect(e.svc.chooseModel(task.newID(), model.defaultChoice)).rejects.toBeInstanceOf(NotFoundError);
});
