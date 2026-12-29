import type { Decorator } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import type { Api } from "../api/client";
import { AppContextProvider } from "../app/AppProviders";
import { fakeApi } from "./fakeApi";

// 画面の Story を偽の Api で描く。イベントは購読しない(noopEvents)
export function StoryProviders({ api, children }: { api: Api; children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <AppContextProvider api={api}>{children}</AppContextProvider>
    </QueryClientProvider>
  );
}

// Story の decorators に置く: decorators: [withApi({ tree: failing })]
export function withApi(overrides: Partial<Api> = {}): Decorator {
  const api = fakeApi(overrides);
  return (Story) => (
    <StoryProviders api={api}>
      <Story />
    </StoryProviders>
  );
}
