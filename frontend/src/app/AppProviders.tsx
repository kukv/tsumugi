import { createContext, type ReactNode, useContext } from "react";
import type { Api } from "../api/client";
import { type ConnectAgentEvents, noopEvents } from "./agentEvents";
import type { Platform } from "./platform";
import { type ConnectWindowFrame, noopWindow } from "./windowFrame";

export type AppContext = {
  api: Api;
  events: ConnectAgentEvents;
  windowFrame: ConnectWindowFrame;
  platform: Platform;
  // 画面に出す版(version.ts の versionLabel)
  version: string;
};

const Context = createContext<AppContext | null>(null);

// events と windowFrame と platform と version は省略可。省略時は何も購読せず、mac の dev とする(テストや Storybook 向け)
export function AppContextProvider({
  api,
  events = noopEvents,
  windowFrame = noopWindow,
  platform = "mac",
  version = "dev",
  children,
}: {
  api: Api;
  events?: ConnectAgentEvents;
  windowFrame?: ConnectWindowFrame;
  platform?: Platform;
  version?: string;
  children: ReactNode;
}) {
  return <Context.Provider value={{ api, events, windowFrame, platform, version }}>{children}</Context.Provider>;
}

export function useApp(): AppContext {
  const value = useContext(Context);
  if (value === null) {
    throw new Error("AppContextProvider がありません");
  }
  return value;
}
