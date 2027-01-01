// 画面に知らせるイベントと、その発行先の境界の型。
import type * as agent from "../domain/agent/agent";
import type * as remote from "../domain/remote/remote";
import type * as task from "../domain/task/task";
import type * as timeline from "../domain/timeline/timeline";

// エージェントの記録が 1 件保存されたことを表す。
export type AgentEventAppended = {
  readonly type: "AgentEventAppended";
  readonly agent: agent.ID;
  readonly event: timeline.Event;
};

// エージェントの状態が変わったことを表す。
export type AgentStatusChanged = {
  readonly type: "AgentStatusChanged";
  readonly agent: agent.ID;
  readonly status: agent.Status;
};

// エージェントが動かしているサブエージェントかプロセスが変わったことを表す。
export type AgentActivitiesChanged = {
  readonly type: "AgentActivitiesChanged";
  readonly agent: agent.ID;
};

// タスクの形(エージェントの増減、ブランチ)か表示名が変わって保存されたことを表す。
export type TaskChanged = {
  readonly type: "TaskChanged";
  readonly task: task.ID;
};

// タスクが作られたか消えた。手元の画面は自分で取り直すので流さない。
export type TaskListChanged = {
  readonly type: "TaskListChanged";
};

// 別の PC とつなぐ機能の、接続コード、許可を待つ相手、覚えた相手のどれかが変わったことを表す。
// 入れた側が相手の許可を待ち始めたときと、待つのを終えたときも出る。
export type RemoteChanged = {
  readonly type: "RemoteChanged";
};

// つないだ相手のタスクの一覧が変わったことを表す。
export type RemoteTasksChanged = {
  readonly type: "RemoteTasksChanged";
  readonly peer: remote.Fingerprint;
};

// つないだ相手の、最後に読んだ会話が変わったことを表す。
export type RemoteTimelineChanged = {
  readonly type: "RemoteTimelineChanged";
  readonly peer: remote.Fingerprint;
  readonly agent: string; // 相手の PC のエージェントの ID
};

// 画面に知らせる出来事。type はイベントの型の名前。
// 種類を足すときは、画面へ流す側(段階 6 の main/)のイベント名と、画面の無効化も合わせて足す。
export type Event =
  | AgentEventAppended
  | AgentStatusChanged
  | AgentActivitiesChanged
  | TaskChanged
  | TaskListChanged
  | RemoteChanged
  | RemoteTasksChanged
  | RemoteTimelineChanged;

// Publisher はイベントの発行先。保存が成功した後にだけ呼ぶ。
export interface Publisher {
  publish(e: Event): void;
}

// Publishers は受け取ったイベントを、全部の発行先に並べた順に発行する。
export class Publishers implements Publisher {
  private readonly ps: readonly Publisher[];

  constructor(ps: readonly Publisher[]) {
    this.ps = ps;
  }

  publish(e: Event): void {
    for (const p of this.ps) {
      p.publish(e);
    }
  }
}
