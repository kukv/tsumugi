import { expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { ConflictError, NotFoundError, ValidationError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as attachmenttest from "./attachmenttest/fake";
import { Service } from "./service";

const owner = agent.newID();
const png = attachment.newName("a.png");

function newEnv(): { svc: Service; store: attachmenttest.Store } {
  const store = new attachmenttest.Store(fspathtest.abs("/att"));
  const tasks = {
    findByAgent: async (id: agent.ID): Promise<task.Task> => {
      if (!id.equals(owner)) throw new NotFoundError("task");
      return {} as task.Task; // 中身は使わない
    },
  };
  return { svc: new Service({ store, tasks, newID: attachment.newID }), store };
}

test("付けたものを、頼んだ順で取り出す。外したものは取り出せない", async () => {
  const { svc } = newEnv();
  const a = await svc.add(owner, png, new Uint8Array(1));
  const b = await svc.add(owner, png, new Uint8Array(2));
  expect(await svc.pick(owner, [b.id, a.id])).toEqual([b, a]);
  await svc.remove(owner, a.id);
  await expect(svc.pick(owner, [a.id])).rejects.toBeInstanceOf(NotFoundError);
  // ほかのエージェントの添付は取り出せない
  await expect(svc.pick(agent.newID(), [b.id])).rejects.toBeInstanceOf(NotFoundError);
});

test("大きすぎるものと、いないエージェントの分は置かない", async () => {
  const { svc, store } = newEnv();
  await expect(svc.add(owner, png, new Uint8Array(20 * 1024 * 1024 + 1))).rejects.toBeInstanceOf(ValidationError);
  await expect(svc.add(agent.newID(), png, new Uint8Array(1))).rejects.toBeInstanceOf(NotFoundError);
  expect(store.count()).toBe(0);
});

test("1 回に付ける数の上限を超えたら断る", async () => {
  const { svc } = newEnv();
  const ids = Array.from({ length: 11 }, () => attachment.newID());
  await expect(svc.pick(owner, ids)).rejects.toBeInstanceOf(ConflictError);
});
