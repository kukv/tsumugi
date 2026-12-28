import { describe, expect, test } from "bun:test";
import { NotFoundError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import type { Event } from "../events";
import { caught, createdTask, newEnv } from "./helpers.test";
import { Service } from "./service";

describe("TestRename", () => {
  test("Rename", async () => {
    const e = newEnv();
    const tk = await createdTask(e);
    const title = task.parseTitle("ログインの修正");
    const events: Event[] = [];
    let savedAtPublish: task.Title | undefined;
    // 発行の時点の状態を確かめるための発行先
    const svc = new Service({
      ...e.deps,
      publisher: {
        publish(ev: Event) {
          events.push(ev);
          // 保存先のフェイクは同期で読めるので、発行した時点の表示名をその場で写す
          const saved = e.tasks.items.find((it) => it.id.equals(tk.id));
          if (saved !== undefined) savedAtPublish = saved.title;
        },
      },
    });

    await svc.rename(tk.id, title);
    expect(events).toEqual([{ type: "TaskChanged", task: tk.id }]);
    expect(savedAtPublish).toEqual(title);
  });
});

describe("TestRenameUnknownTask", () => {
  test("RenameUnknownTask", async () => {
    const e = newEnv();
    const err = await caught(e.svc.rename(task.newID(), task.parseTitle("x")));
    expect(err).toBeInstanceOf(NotFoundError);
    expect(e.pub.events()).toEqual([]);
  });
});
