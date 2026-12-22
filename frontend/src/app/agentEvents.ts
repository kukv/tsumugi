import { Events } from "@wailsio/runtime";

// Go の desktop.Publisher が出すイベント。中身は ID と種類だけで、画面はクエリを無効化して取り直す。
// task はタスクの形(エージェントの増減)か表示名が変わったこと
export type AgentEvent =
  | { type: "event"; agentId: string; kind: string }
  | { type: "status"; agentId: string; status: string }
  | { type: "task"; taskId: string };

// 購読を始め、やめる関数を返す
export type ConnectAgentEvents = (onEvent: (e: AgentEvent) => void) => () => void;

// 中身が null のイベントは、どのエージェント(タスク)のものか分からないので無視する
export const connectWailsEvents: ConnectAgentEvents = (onEvent) => {
  const offEvent = Events.On("agent:event", (e) => {
    const data = e.data as { agentId: string; kind: string } | null;
    if (!data) return;
    onEvent({ type: "event", agentId: data.agentId, kind: data.kind });
  });
  const offStatus = Events.On("agent:status", (e) => {
    const data = e.data as { agentId: string; status: string } | null;
    if (!data) return;
    onEvent({ type: "status", agentId: data.agentId, status: data.status });
  });
  const offTask = Events.On("task:changed", (e) => {
    const data = e.data as { taskId: string } | null;
    if (!data) return;
    onEvent({ type: "task", taskId: data.taskId });
  });
  return () => {
    offEvent();
    offStatus();
    offTask();
  };
};

// 何も購読しない(テストと Storybook 向け)
export const noopEvents: ConnectAgentEvents = () => () => {};
