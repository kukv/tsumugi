import { Events } from "@wailsio/runtime";

// Go の desktop.Publisher が出すイベント。中身は ID と種類だけで、画面はクエリを無効化して取り直す
export type AgentEvent =
  | { type: "event"; agentId: string; kind: string }
  | { type: "status"; agentId: string; status: string };

// 購読を始め、やめる関数を返す
export type ConnectAgentEvents = (onEvent: (e: AgentEvent) => void) => () => void;

export const connectWailsEvents: ConnectAgentEvents = (onEvent) => {
  const offEvent = Events.On("agent:event", (e) => {
    const data = e.data as { agentId: string; kind: string };
    onEvent({ type: "event", agentId: data.agentId, kind: data.kind });
  });
  const offStatus = Events.On("agent:status", (e) => {
    const data = e.data as { agentId: string; status: string };
    onEvent({ type: "status", agentId: data.agentId, status: data.status });
  });
  return () => {
    offEvent();
    offStatus();
  };
};

// 何も購読しない(テストと Storybook 向け)
export const noopEvents: ConnectAgentEvents = () => () => {};
