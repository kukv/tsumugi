import type { ConnectAgentEvents } from "./agentEvents";
import type { SubscribeMessages } from "./electrobunMessages";

// Electrobun 版のエージェントのイベント。bun からのメッセージを AgentEvent に写す
export function connectElectrobunEvents(subscribe: SubscribeMessages): ConnectAgentEvents {
  return (onEvent) => {
    const offs = [
      subscribe("agentEvent", ({ agentId, kind }) => onEvent({ type: "event", agentId, kind })),
      subscribe("agentStatus", ({ agentId, status }) => onEvent({ type: "status", agentId, status })),
      subscribe("agentActivities", ({ agentId }) => onEvent({ type: "activities", agentId })),
      subscribe("taskChanged", ({ taskId }) => onEvent({ type: "task", taskId })),
      subscribe("attentionOpen", ({ taskId, agentId, requestId }) =>
        onEvent({ type: "open", taskId, agentId, requestId }),
      ),
      subscribe("remoteChanged", () => onEvent({ type: "remote" })),
      subscribe("remoteTasksChanged", ({ peerId }) => onEvent({ type: "remoteTasks", peerId })),
      subscribe("remoteTimelineChanged", ({ peerId, agentId }) => onEvent({ type: "remoteTimeline", peerId, agentId })),
    ];
    return () => {
      for (const off of offs) off();
    };
  };
}
