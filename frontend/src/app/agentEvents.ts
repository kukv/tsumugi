import { Events } from "@wailsio/runtime";

// 通知から開く会話と、その返事待ちの確認
export type OpenTarget = { taskId: string; agentId: string; requestId: string };

// Go が出すイベント。中身は ID と種類だけ。open 以外は、画面がクエリを無効化して取り直す。
// task はタスクの形(エージェントの増減)か表示名が変わったこと、open は通知が押されたこと
export type AgentEvent =
  | { type: "event"; agentId: string; kind: string }
  | { type: "status"; agentId: string; status: string }
  | { type: "task"; taskId: string }
  | ({ type: "open" } & OpenTarget);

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
  const offOpen = Events.On("attention:open", (e) => {
    const data = e.data as OpenTarget | null;
    if (!data) return;
    onEvent({ type: "open", taskId: data.taskId, agentId: data.agentId, requestId: data.requestId });
  });
  return () => {
    offEvent();
    offStatus();
    offTask();
    offOpen();
  };
};

// 何も購読しない(テストと Storybook 向け)
export const noopEvents: ConnectAgentEvents = () => () => {};
