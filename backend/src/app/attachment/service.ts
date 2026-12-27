// 添付のユースケースと、それが使う境界の型。
import type * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import type * as task from "../../domain/task/task";

// Content は添付と、その中身。
export type Content = {
  readonly file: attachment.Attachment;
  readonly data: Uint8Array;
};

// Store は添付のコピーの置き場所。実装は infra/attachments に置く。
export interface Store {
  save(
    owner: agent.ID,
    id: attachment.ID,
    name: attachment.Name,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<attachment.Attachment>;
  // find と read は、無ければ NotFoundError を投げる。
  find(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<attachment.Attachment>;
  read(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<Content>;
  // remove は無くても投げない。
  remove(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<void>;
}

// Tasks はエージェント(リードを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

export type Deps = {
  readonly store: Store;
  readonly tasks: Tasks;
  readonly newID: () => attachment.ID;
};

export class Service {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // add は owner の会話で送る前の添付のコピーを置く。
  async add(
    owner: agent.ID,
    name: attachment.Name,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<attachment.Attachment> {
    attachment.requireSize(name, data.byteLength);
    // 閉じたタスクのエージェントのコピーを残さないよう、いることを確かめる
    await this.deps.tasks.findByAgent(owner, signal);
    return this.deps.store.save(owner, this.deps.newID(), name, data, signal);
  }

  // remove は送る前に外した添付のコピーを消す。
  remove(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<void> {
    return this.deps.store.remove(owner, id, signal);
  }

  read(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<Content> {
    return this.deps.store.read(owner, id, signal);
  }

  // pick は 1 回のメッセージに付ける添付を、ids の順で返す。
  async pick(owner: agent.ID, ids: readonly attachment.ID[], signal?: AbortSignal): Promise<attachment.Attachment[]> {
    attachment.requireCount(ids);
    const out: attachment.Attachment[] = [];
    for (const id of ids) out.push(await this.deps.store.find(owner, id, signal));
    return out;
  }
}
