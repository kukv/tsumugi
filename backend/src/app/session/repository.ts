// セッションが使う保存先の境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import type * as command from "../../domain/command/command";
import type * as model from "../../domain/model/model";
import type * as settings from "../../domain/settings/settings";
import type * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";

// AgentStore はエージェントを持つタスクの読み書き。実装は infra/filestore(task.Repository と同じもの)。
export interface AgentStore {
  // findByAgent は id のエージェントを持つタスクを返す。なければ NotFoundError を投げる。
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
  // update は id のタスクを読み、fn を当てて保存する。読んでから書くまでを他の更新と取り合わない。
  // fn は保存先の排他の中で呼ばれるので、fn から保存先を呼ばない(同期の関数にする)。
  update(id: task.ID, fn: (cur: task.Task) => task.Task, signal?: AbortSignal): Promise<task.Task>;
}

// SettingsReader は今の設定を返す。実装は infra/filestore(settings.Repository と同じもの)。
export interface SettingsReader {
  load(signal?: AbortSignal): Promise<settings.Settings>;
}

// TimelineRepository はエージェントごとの記録の保存先。実装は infra/filestore に置く。
export interface TimelineRepository {
  append(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
  // appendAll は evs を並びのまま、1 回の書き込みで足す(途中までだけが残らないように)。
  appendAll(id: agent.ID, evs: readonly timeline.Event[], signal?: AbortSignal): Promise<void>;
  // list は記録を古い順に返す。ファイルがなければ空。
  list(id: agent.ID, signal?: AbortSignal): Promise<timeline.Event[]>;
  // delete は記録を消す。ファイルがなくても投げない。
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// Outbox は、まだ CLI に流していないメッセージの溜め置き。実装は infra/filestore に置く。
export interface Outbox {
  // push は id の溜め置きの末尾に ev を積む。
  push(id: agent.ID, ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void>;
  // prepend は id の溜め置きの先頭に、evs を並びのまま積む。
  prepend(id: agent.ID, evs: readonly timeline.MessageEvent[], signal?: AbortSignal): Promise<void>;
  // list は id の溜め置きを古い順に返す。無ければ空。
  list(id: agent.ID, signal?: AbortSignal): Promise<timeline.MessageEvent[]>;
  // drop は id の溜め置きを先頭から n 件消す。
  drop(id: agent.ID, n: number, signal?: AbortSignal): Promise<void>;
  // replace は id の溜め置きを evs に置き換える。
  replace(id: agent.ID, evs: readonly timeline.MessageEvent[], signal?: AbortSignal): Promise<void>;
}

// CommandStore は最後に取れたコマンドの一覧の保存先。実装は infra/filestore に置く。
export interface CommandStore {
  // last は ai の、最後に保存した一覧を返す。まだ保存していなければ空。
  last(ai: model.AI, signal?: AbortSignal): Promise<command.Command[]>;
  saveLast(ai: model.AI, cmds: readonly command.Command[], signal?: AbortSignal): Promise<void>;
}

// AttachmentStore は添付のコピーの置き場所。実装は infra/attachments に置く。
export interface AttachmentStore {
  // find は中身まで読めた添付を返す。無ければ NotFoundError。
  find(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<attachment.Attachment>;
}

// ModelStore は最後に取れたモデルの一覧の保存先。実装は infra/filestore に置く。
export interface ModelStore {
  // last は ai の、最後に保存した一覧を返す。まだ保存していなければ空。
  last(ai: model.AI, signal?: AbortSignal): Promise<model.Model[]>;
  saveLast(ai: model.AI, models: readonly model.Model[], signal?: AbortSignal): Promise<void>;
}

// AppliedStore は、実際に使われたモデルとエフォートの記録の保存先。実装は infra/filestore に置く。
export interface AppliedStore {
  // list は記録を新しい順に返す。まだ保存していなければ空。
  list(signal?: AbortSignal): Promise<readonly model.AppliedRecord[]>;
  // save は r を記録に足す(model.remember)。
  save(r: model.AppliedRecord, signal?: AbortSignal): Promise<void>;
}

// ContextStore はエージェントごとの、最後に取れたコンテキストの使用率の保存先。実装は infra/filestore に置く。
export interface ContextStore {
  // last は id の最後に保存した値を返す。まだ保存していなければ undefined。
  last(id: agent.ID, signal?: AbortSignal): Promise<usage.Context | undefined>;
  save(id: agent.ID, c: usage.Context, signal?: AbortSignal): Promise<void>;
}
