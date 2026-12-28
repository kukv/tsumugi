// 画面に知らせるイベントと、その発行先の境界の型。
import type * as agent from "../domain/agent/agent";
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

// タスクの形(エージェントの増減、ブランチ)か表示名が変わって保存されたことを表す。
export type TaskChanged = {
  readonly type: "TaskChanged";
  readonly task: task.ID;
};

// 画面に知らせる出来事。type はイベントの型の名前。
// 種類を足すときは、画面へ流す側(段階 6 の main/)のイベント名と、画面の無効化も合わせて足す。
export type Event = AgentEventAppended | AgentStatusChanged | TaskChanged;

// Publisher はイベントの発行先。保存が成功した後にだけ呼ぶ。
export interface Publisher {
  publish(e: Event): void;
}

// Publishers は受け取ったイベントを、全部の発行先に足した順に発行する。
export class Publishers implements Publisher {
  private ps: readonly Publisher[];

  constructor(ps: readonly Publisher[] = []) {
    this.ps = ps;
  }

  // add は発行先を足し、外す関数を返す(2 度目からは何もしない)。
  // 配っている途中で足し引きしても、そのイベントは配り始めたときの発行先に届く。
  add(p: Publisher): () => void {
    this.ps = [...this.ps, p];
    let added = true;
    return () => {
      if (!added) return;
      added = false;
      this.ps = this.ps.filter((x) => x !== p);
    };
  }

  publish(e: Event): void {
    // 足し引きは一覧ごと置き換えるので、配り始めたときの一覧はここでは変わらない
    for (const p of this.ps) {
      p.publish(e);
    }
  }
}
