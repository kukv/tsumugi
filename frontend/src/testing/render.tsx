import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Api } from "../api/client";
import type { ConnectAgentEvents } from "../app/agentEvents";
import { AppContextProvider } from "../app/AppProviders";
import { fakeApi } from "./fakeApi";

// テストで画面を偽の Api(と偽のイベント)で描く。テストごとに新しいキャッシュを使う
export function renderWithApi(
  ui: ReactNode,
  { api = fakeApi(), events }: { api?: Api; events?: ConnectAgentEvents } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <AppContextProvider api={api} events={events}>
        {ui}
      </AppContextProvider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}
