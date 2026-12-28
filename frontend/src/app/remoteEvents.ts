import type { RemoteMessages } from "../../../backend/src/rpc/remote";
import type { AgentStatus } from "../api/client";
import type { AgentEvent, OpenTarget } from "./agentEvents";

// changed は PC が増えた・減った・状態が変わったこと、event は手元以外の PC で起きたこと、
// open は手元以外の PC の通知が押されたこと
export type RemoteEvent =
  | { type: "changed"; machine: string }
  | { type: "event"; machine: string; event: Exclude<AgentEvent, { type: "open" }> }
  | { type: "open"; machine: string; target: OpenTarget };

// 購読を始め、やめる関数を返す
export type ConnectRemoteEvents = (onEvent: (e: RemoteEvent) => void) => () => void;

// name のメッセージを受け始め、やめる関数を返す
export type SubscribeRemoteMessages = <K extends keyof RemoteMessages>(
  name: K,
  listener: (payload: RemoteMessages[K]) => void,
) => () => void;

const statuses: AgentStatus[] = ["stopped", "starting", "idle", "working", "waiting"];
const isStatus = (v: unknown): v is AgentStatus => statuses.some((s) => s === v);

// 相手から届いたメッセージを AgentEvent にする。中身は相手が決めるので、形を確かめ、知らないものは捨てる。
// attentionOpen と windowFrame は相手の PC の窓の話なので使わない(手元で押された通知は remoteAttentionOpen で届く)
function parseEvent(name: string, payload: unknown): Exclude<AgentEvent, { type: "open" }> | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { agentId, kind, status, taskId } = payload as Record<string, unknown>;
  switch (name) {
    case "agentEvent":
      return typeof agentId === "string" && typeof kind === "string" ? { type: "event", agentId, kind } : null;
    case "agentStatus":
      return typeof agentId === "string" && isStatus(status) ? { type: "status", agentId, status } : null;
    case "taskChanged":
      return typeof taskId === "string" ? { type: "task", taskId } : null;
    default:
      return null;
  }
}

export function connectRemoteEvents(subscribe: SubscribeRemoteMessages): ConnectRemoteEvents {
  return (onEvent) => {
    const offs = [
      subscribe("machineChanged", ({ id }) => onEvent({ type: "changed", machine: id })),
      subscribe("remoteEvent", ({ machine, name, payload }) => {
        const event = parseEvent(name, payload);
        if (event) onEvent({ type: "event", machine, event });
      }),
      subscribe("remoteAttentionOpen", ({ machine, taskId, agentId, requestId }) =>
        onEvent({ type: "open", machine, target: { taskId, agentId, requestId } }),
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  };
}
