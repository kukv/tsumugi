import type { Api, MachineView, RemoteSettingsView } from "../api/client";
import type { RemoteApi } from "../api/remote";
import { localMachine } from "../app/machines";
import type { Remote } from "../app/remote";
import type { RemoteEvent } from "../app/remoteEvents";
import { fakeApi } from "./fakeApi";

const machine = (
  id: string,
  kind: MachineView["kind"],
  name: string,
  more: Partial<MachineView> = {},
): MachineView => ({
  id,
  kind,
  name,
  via: "",
  state: "online",
  version: "2026.12.29.001",
  ...more,
});

export const sampleLocal = machine(localMachine, "local", "macbook");
export const sampleWindows = machine("m-win", "remote", "win-desktop");
// win-desktop の中の WSL(win-desktop が中継する)
export const sampleWsl = machine("m-wsl", "wsl", "win-desktop / Ubuntu(WSL)", { via: "m-win" });
export const sampleOffline = machine("m-off", "remote", "macbook", { state: "offline" });
export const sampleIncompatible = machine("m-old", "remote", "mac-mini", {
  state: "incompatible",
  version: "2026.12.20.001",
});

export const sampleRemoteSettings: RemoteSettingsView = {
  ready: true,
  on: true,
  problem: "",
  peers: [{ id: "p1", name: "win-desktop" }],
  distros: [
    { name: "Ubuntu", on: true },
    { name: "Debian", on: false },
  ],
};

/**
 * 偽のリモート接続。machines は触れる PC、apis は PC の ID ごとの Api(無ければ既定の偽物)、api はリモート接続の要求の差し替え。
 * emit でイベントを流し、setMachines で PC の一覧を替える(知らせは emit で流す)
 */
export function fakeRemote({
  machines,
  apis = {},
  api = {},
}: {
  machines: MachineView[];
  apis?: Record<string, Api>;
  api?: Partial<RemoteApi>;
}): Remote & { emit: (e: RemoteEvent) => void; setMachines: (next: MachineView[]) => void } {
  let current = machines;
  const all = new Map(Object.entries(apis));
  const listeners = new Set<(e: RemoteEvent) => void>();
  return {
    api: {
      machines: async () => current,
      remoteSettings: async () => sampleRemoteSettings,
      setRemoteAccess: async () => {},
      startPairing: async () => ({ code: "K7QM2X9R", expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
      pairMachine: async () => {},
      removeMachine: async () => {},
      revokePeer: async () => {},
      setDistro: async () => {},
      ...api,
    },
    apiFor: (id) => {
      const found = all.get(id) ?? fakeApi();
      all.set(id, found);
      return found;
    },
    events: (onEvent) => {
      listeners.add(onEvent);
      return () => listeners.delete(onEvent);
    },
    emit: (e) => listeners.forEach((l) => l(e)),
    setMachines: (next) => {
      current = next;
    },
  };
}
