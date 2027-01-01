// タスクのユースケースが使う境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import type * as fspath from "../../domain/fspath/fspath";
import type * as model from "../../domain/model/model";
import type * as repo from "../../domain/repo/repo";
import type * as settings from "../../domain/settings/settings";
import type * as task from "../../domain/task/task";
import type * as workspace from "../../domain/workspace/workspace";
import type { Publisher } from "../events";
import type { Git } from "./git";
import type { Repository } from "./repository";

// WorkspaceFinder はワークスペースを名前で引く。
export interface WorkspaceFinder {
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace>;
}

// Stopper はエージェントのプロセスを止める。実装は session.Manager。
export interface Stopper {
  stop(id: agent.ID, signal?: AbortSignal): Promise<void>;
  // retire はプロセスを止め、以後の send と deliver を断る(閉じる途中のタスクのプロセスを起こさないため)。
  retire(id: agent.ID, signal?: AbortSignal): Promise<void>;
  // retireIdle は手が空いている(待機中か停止中)ときだけ retire して true を返す。そうでなければ何もせずに false を返す。
  retireIdle(id: agent.ID, signal?: AbortSignal): Promise<boolean>;
  // reinstate は retire で断っていたのをやめる。Manager の reinstate は起動と停止を挟んで持たれる
  // ロック(op)を取るので、空くのを待つ Promise を返す。失敗しない(reject しない)。
  // close の巻き戻しはこれを await し、reject したらそこで止まるので、実装は reject しないこと。
  reinstate(id: agent.ID): Promise<void>;
}

// Talks はエージェントの会話。実装は session.Manager。
export interface Talks {
  status(id: agent.ID): agent.Status;
  // exclusively は、id の会話の起動と送信に重ならないように fn を流す。
  exclusively<T>(id: agent.ID, fn: () => Promise<T>): Promise<T>;
}

// SettingsReader は今の設定を返す。実装は infra/filestore。
export interface SettingsReader {
  load(signal?: AbortSignal): Promise<settings.Settings>;
}

// Launches は、タスクの worktree で起動したアプリを止める。実装は launch.Service。
export interface Launches {
  // stopTask は id のタスクで起動したものを全部止め、終わるまで待つ。
  stopTask(id: task.ID): Promise<void>;
  // stopWorktree は worktree で起動したものを全部止め、終わるまで待つ。
  stopWorktree(worktree: fspath.Abs): Promise<void>;
  // isRunning は worktree で起動したものが、いま動いているかを返す。
  isRunning(worktree: fspath.Abs): boolean;
}

// Sender は利用者のメッセージをエージェントに送る。実装は session.Manager。
export interface Sender {
  send(id: agent.ID, text: string, attachments: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void>;
}

// SpecReviews は、ワークスペースがエージェントに spec の承認を求めるかを切り替える。実装は workspace.Service。
export interface SpecReviews {
  // setSpecReview は切り替えて保存し、保存したワークスペースを返す。なければ NotFoundError を投げる。
  setSpecReview(name: workspace.Name, on: boolean, signal?: AbortSignal): Promise<workspace.Workspace>;
}

// AgentDataDeleter はエージェントに付くデータ(記録、溜め置きのメッセージ、使用率、添付のコピー)のうち、1 種類を消す。
export interface AgentDataDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// ConfigRootRemover はエージェントの「設定の写し」を消す。無ければ何もしない。実装は infra/configroot。
export interface ConfigRootRemover {
  remove(a: agent.Agent, signal?: AbortSignal): Promise<void>;
}

// ModelLister は ai の、最後に取れたモデルの一覧を返す(取れていなければ空)。
export interface ModelLister {
  last(ai: model.AI, signal?: AbortSignal): Promise<readonly model.Model[]>;
}

// RepoFinder はリポジトリの置き場所の下で見つかったリポジトリを返す。実装は workspace.Service。
export interface RepoFinder {
  repos(signal?: AbortSignal): Promise<repo.Candidate[]>;
}

// Dirs はディレクトリの操作。app で fs を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
export interface Dirs {
  exists(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
  removeAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
  // mkdirAll は dir を親ごと作る。すでにあっても投げない。
  mkdirAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
}

// Service が使うもの。
export type Deps = {
  readonly tasks: Repository;
  readonly workspaces: WorkspaceFinder;
  readonly git: Git;
  readonly dirs: Dirs;
  readonly stopper: Stopper;
  readonly talks: Talks;
  readonly settings: SettingsReader;
  readonly launches: Launches;
  readonly sender: Sender;
  readonly specReviews: SpecReviews;
  readonly timeline: AgentDataDeleter; // エージェントの記録
  readonly outbox: AgentDataDeleter; // 溜め置きのメッセージ
  readonly contexts: AgentDataDeleter; // 最後に取れたコンテキストの使用率
  readonly attachments: AgentDataDeleter; // 会話に添付したファイルのコピー
  readonly configRoots: ConfigRootRemover;
  readonly models: ModelLister;
  readonly repos: RepoFinder;
  readonly publisher: Publisher;
  readonly now: () => Date;
  readonly newTaskID: () => task.ID;
  readonly newAgentID: () => agent.ID;
};
