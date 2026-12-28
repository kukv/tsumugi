import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { Api, MachineView } from "../api/client";
import { type ConnectAgentEvents, noopEvents } from "./agentEvents";
import { isLocal, isOnline, localMachine, onlyLocal } from "./machines";
import type { Platform } from "./platform";
import { type QueryKeys, queryKeysFor } from "./queryKeys";
import type { Remote } from "./remote";
import { type ConnectWindowFrame, noopWindow } from "./windowFrame";

export type AppContext = {
  // machine の Api とクエリのキー。MachineScope の中では、その PC のもの
  api: Api;
  keys: QueryKeys;
  // 触っている PC。MachineScope の外では手元の PC
  machine: MachineView;
  // machine に要求が届くか。届かないあいだは、操作のボタンを押せなくする
  online: boolean;
  // PC の ID からその PC の Api を引く
  apiOf: (machine: string) => Api;
  // ほかの PC を触るための依存。無ければ手元の 1 台だけ
  remote: Remote | undefined;
  events: ConnectAgentEvents;
  windowFrame: ConnectWindowFrame;
  platform: Platform;
  // 画面に出す版(version.ts の versionLabel)
  version: string;
};

const Context = createContext<AppContext | null>(null);

const localKeys = queryKeysFor(localMachine);

// api 以外は省略可。省略時は何も購読せず、手元の PC だけを触る mac の dev とする(テストや Storybook 向け)
export function AppContextProvider({
  api,
  remote,
  events = noopEvents,
  windowFrame = noopWindow,
  platform = "mac",
  version = "dev",
  children,
}: {
  api: Api;
  remote?: Remote;
  events?: ConnectAgentEvents;
  windowFrame?: ConnectWindowFrame;
  platform?: Platform;
  version?: string;
  children: ReactNode;
}) {
  const value = useMemo<AppContext>(
    () => ({
      api,
      keys: localKeys,
      machine: onlyLocal,
      online: true,
      apiOf: (machine) => (machine === localMachine || !remote ? api : remote.apiFor(machine)),
      remote,
      events,
      windowFrame,
      platform,
      version,
    }),
    [api, remote, events, windowFrame, platform, version],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

// 中の部品が触る PC を machine にする。中の useApp は、その PC の api と keys を返す
export function MachineScope({ machine, children }: { machine: MachineView; children: ReactNode }) {
  const outer = useApp();
  const value = useMemo<AppContext>(
    () => ({
      ...outer,
      api: outer.apiOf(machine.id),
      keys: isLocal(machine) ? localKeys : queryKeysFor(machine.id),
      machine,
      online: isOnline(machine),
    }),
    [outer, machine],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useApp(): AppContext {
  const value = useContext(Context);
  if (value === null) {
    throw new Error("AppContextProvider がありません");
  }
  return value;
}
