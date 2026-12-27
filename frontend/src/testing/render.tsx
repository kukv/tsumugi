import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Api } from "../api/client";
import type { ConnectAgentEvents } from "../app/agentEvents";
import { AppContextProvider } from "../app/AppProviders";
import type { Platform } from "../app/platform";
import type { ConnectWindowFrame } from "../app/windowFrame";
import { fakeApi } from "./fakeApi";

// テストで画面を偽の Api(と偽のイベント・窓の状態・OS・版)で描く。テストごとに新しいキャッシュを使う
export function renderWithApi(
  ui: ReactNode,
  {
    api = fakeApi(),
    events,
    windowFrame,
    platform,
    version,
  }: {
    api?: Api;
    events?: ConnectAgentEvents;
    windowFrame?: ConnectWindowFrame;
    platform?: Platform;
    version?: string;
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <AppContextProvider api={api} events={events} windowFrame={windowFrame} platform={platform} version={version}>
        {ui}
      </AppContextProvider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}
