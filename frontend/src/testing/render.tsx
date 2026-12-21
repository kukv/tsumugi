import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Api } from "../api/client";
import type { ConnectAgentEvents } from "../app/agentEvents";
import { AppContextProvider } from "../app/AppProviders";
import type { ConnectFullscreen } from "../app/fullscreen";
import { fakeApi } from "./fakeApi";

// テストで画面を偽の Api(と偽のイベント、全画面の出入り)で描く。テストごとに新しいキャッシュを使う
export function renderWithApi(
  ui: ReactNode,
  {
    api = fakeApi(),
    events,
    fullscreen,
  }: { api?: Api; events?: ConnectAgentEvents; fullscreen?: ConnectFullscreen } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <AppContextProvider api={api} events={events} fullscreen={fullscreen}>
        {ui}
      </AppContextProvider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}
