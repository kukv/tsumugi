import { QueryClientProvider } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useState } from "react";
import { type Api, createApi } from "../api/client";
import { type ConnectAgentEvents, connectWailsEvents, noopEvents } from "./agentEvents";
import type { Platform } from "./platform";
import { createQueryClient } from "./queryClient";
import { type ConnectWindowFrame, connectWailsWindow, noopWindow } from "./windowFrame";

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

// アプリの本番の依存(Wails のバインディングとイベント)を渡す。platform は main.tsx が調べて渡す
export function AppProviders({ platform, children }: { platform: Platform; children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  const [api] = useState(createApi);
  return (
    <QueryClientProvider client={queryClient}>
      <AppContextProvider api={api} events={connectWailsEvents} windowFrame={connectWailsWindow} platform={platform}>
        {children}
      </AppContextProvider>
    </QueryClientProvider>
  );
}
