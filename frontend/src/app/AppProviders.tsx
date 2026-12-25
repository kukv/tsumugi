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
};

const Context = createContext<AppContext | null>(null);

// events と windowFrame と platform は省略可。省略時は何も購読せず、mac とする(テストや Storybook 向け)
export function AppContextProvider({
  api,
  events = noopEvents,
  windowFrame = noopWindow,
  platform = "mac",
  children,
}: {
  api: Api;
  events?: ConnectAgentEvents;
  windowFrame?: ConnectWindowFrame;
  platform?: Platform;
  children: ReactNode;
}) {
  return <Context.Provider value={{ api, events, windowFrame, platform }}>{children}</Context.Provider>;
}

export function useApp(): AppContext {
  const value = useContext(Context);
  if (value === null) {
    throw new Error("AppContextProvider がありません");
  }
  return value;
}
