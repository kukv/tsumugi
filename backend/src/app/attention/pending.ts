// 返事を待っている許可確認の一覧。イベントを受けて足し引きする。
import * as agent from "../../domain/agent/agent";
import type * as timeline from "../../domain/timeline/timeline";
import type { Event, Publisher } from "../events";

// Ask は返事を待っている許可確認。同じ ID の確認が出直しても別の確認として扱えるよう、オブジェクトの同一性で見分ける。
export type Ask = {
  readonly agent: agent.ID;
  readonly event: timeline.PermissionRequestEvent;
};

function is(a: Ask, id: agent.ID, requestID: string): boolean {
  return a.agent.equals(id) && a.event.requestID === requestID;
}

// Pending は返事待ちの一覧を持つ。
export class Pending implements Publisher {
  private asks: readonly Ask[]; // 届いた順。変えるときは一覧ごと置き換える

  constructor(asks: readonly Ask[] = []) {
    this.asks = asks;
  }

  // list はいまの一覧を届いた順に返す。返した一覧はあとから変わらない。
  list(): readonly Ask[] {
    return this.asks;
  }

  publish(e: Event): void {
    switch (e.type) {
      case "AgentEventAppended":
        if (e.event.kind === "permission_request") {
          this.add(e.agent, e.event);
        } else if (e.event.kind === "permission_resolved") {
          const { requestID } = e.event;
          this.drop((a) => is(a, e.agent, requestID));
        }
        break;
      case "AgentStatusChanged":
        // 返事の保存に失敗すると permission_resolved は届かない。止まったエージェントの確認にはもう答えられないので、まとめて外す
        if (!agent.isRunning(e.status)) {
          this.drop((a) => a.agent.equals(e.agent));
        }
        break;
      case "TaskChanged":
        break;
      default:
        e satisfies never;
    }
  }

  private add(id: agent.ID, ev: timeline.PermissionRequestEvent): void {
    if (this.asks.some((a) => is(a, id, ev.requestID))) {
      return;
    }
    this.asks = [...this.asks, { agent: id, event: ev }];
  }

  private drop(match: (a: Ask) => boolean): void {
    this.asks = this.asks.filter((a) => !match(a));
  }
}
