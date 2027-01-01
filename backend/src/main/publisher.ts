// app のイベントを画面(webview)へのメッセージに写して送る。
import type * as app from "../app/events";
import { errorText } from "../domain/errors";
import type { TsumugiRPC } from "../rpc/schema";

// Messages は bun から画面へのメッセージの名前と中身。
export type Messages = TsumugiRPC["webview"]["messages"];

// Send は画面へメッセージを 1 つ送る。T6 で Electrobun の rpc.send に結ぶ。
export type Send = <K extends keyof Messages>(name: K, payload: Messages[K]) => void;

// Publisher は app.Publisher の実装で、イベントを画面へのメッセージとして送る。
//
// publish は session.Manager がエージェントごとの順番待ちの中で呼ぶので、待たず、投げない。
// Electrobun の send は列に積むだけで待たないので、こちらで列は持たない。
// 送り先を結ぶ前のイベントと、送り先が投げたイベントは捨ててログに残す(画面は次のイベントで取り直す)。
export class Publisher implements app.Publisher {
  private send: Send | undefined;

  // connect は送り先を結ぶ。窓と webview ができたあとに呼ぶ。
  connect(send: Send): void {
    this.send = send;
  }

  // disconnect は送り先を外す。終わるときの片づけの最後に呼ぶ。あとのイベントは捨てる。
  disconnect(): void {
    this.send = undefined;
  }

  publish(e: app.Event): void {
    switch (e.type) {
      case "AgentEventAppended":
        // 中身は載せず、画面が時系列を取り直す
        this.emit("agentEvent", { agentId: e.agent.toString(), kind: e.event.kind });
        return;
      case "AgentStatusChanged":
        // 画面はツリーを取り直す
        this.emit("agentStatus", { agentId: e.agent.toString(), status: e.status });
        return;
      case "AgentActivitiesChanged":
        this.emit("agentActivities", { agentId: e.agent.toString() });
        return;
      case "TaskChanged":
        // タスクの形(エージェントの増減)か表示名が変わったので、画面はツリーを取り直す
        this.emit("taskChanged", { taskId: e.task.toString() });
        return;
      case "TaskListChanged":
        // 手元の画面は、作成と削除のあとに自分で取り直す
        return;
      case "RemoteChanged":
        this.emit("remoteChanged", {});
        return;
      case "RemoteTasksChanged":
        this.emit("remoteTasksChanged", { peerId: e.peer });
        return;
      case "RemoteTimelineChanged":
        this.emit("remoteTimelineChanged", { peerId: e.peer, agentId: e.agent });
        return;
      default:
        // 戻り値が void なので、種類を足し忘れても型では落ちない。ここで網羅を確かめて型で気づき、実行時はログに残して捨てる
        e satisfies never;
        console.error("知らない種類のイベントです", { event: e });
    }
  }

  private emit<K extends keyof Messages>(name: K, payload: Messages[K]): void {
    const send = this.send;
    if (send === undefined) {
      console.warn("画面がまだ無いのでイベントを捨てます", { name });
      return;
    }
    try {
      send(name, payload);
    } catch (e) {
      console.error("画面へイベントを送れません", { name, err: errorText(e) });
    }
  }
}
