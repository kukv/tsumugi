import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useState } from "react";
import { type Api, createApi } from "../api/client";
import { type ConnectAgentEvents, connectWailsEvents, noopEvents } from "./agentEvents";
import { type ConnectFullscreen, connectWailsFullscreen, noFullscreen } from "./fullscreen";

export type AppContext = { api: Api; events: ConnectAgentEvents; fullscreen: ConnectFullscreen };

const Context = createContext<AppContext | null>(null);

// events と fullscreen は省略可。省略時は何も購読しない(テストや Storybook 向け)
export function AppContextProvider({
  api,
  events = noopEvents,
  fullscreen = noFullscreen,
  children,
}: {
  api: Api;
  events?: ConnectAgentEvents;
  fullscreen?: ConnectFullscreen;
  children: ReactNode;
}) {
  return <Context.Provider value={{ api, events, fullscreen }}>{children}</Context.Provider>;
}

export function useApp(): AppContext {
  const value = useContext(Context);
  if (value === null) {
    throw new Error("AppContextProvider がありません");
  }
  return value;
}

// アプリの本番の依存(Wails のバインディングとイベント)を渡す
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // 相手は同じ機械の Go なので、失敗を取り直しても結果は変わらない。すぐに失敗を見せる
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
      }),
  );
  const [api] = useState(createApi);
  return (
    <QueryClientProvider client={queryClient}>
      <AppContextProvider api={api} events={connectWailsEvents} fullscreen={connectWailsFullscreen}>
        {children}
      </AppContextProvider>
    </QueryClientProvider>
  );
}
