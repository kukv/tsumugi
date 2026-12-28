import type { Api } from "../api/client";
import { createMachineApi, createRemoteApi, type RemoteApi, type RemoteRequest } from "../api/remote";
import { connectRemoteEvents, type ConnectRemoteEvents, type SubscribeRemoteMessages } from "./remoteEvents";

// ほかの PC を触るための依存。渡さなければ、触れる PC は手元の 1 台だけになり、リモートの要求を一度も送らない
export type Remote = {
  api: RemoteApi;
  // 手元以外の PC の Api。同じ PC には同じものを返す
  apiFor: (machine: string) => Api;
  events: ConnectRemoteEvents;
};

export function createRemote(
  { request, subscribe }: { request: RemoteRequest; subscribe: SubscribeRemoteMessages },
  local: Api,
): Remote {
  const apis = new Map<string, Api>();
  return {
    api: createRemoteApi(request),
    apiFor: (machine) => {
      const api = apis.get(machine) ?? createMachineApi(request, local, machine);
      apis.set(machine, api);
      return api;
    },
    events: connectRemoteEvents(subscribe),
  };
}
