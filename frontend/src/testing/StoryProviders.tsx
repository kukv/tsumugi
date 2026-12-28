import type { Decorator } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import type { Api, MachineView } from "../api/client";
import { AppContextProvider, MachineScope } from "../app/AppProviders";
import { onlyLocal } from "../app/machines";
import type { Platform } from "../app/platform";
import type { Remote } from "../app/remote";
import { fakeApi } from "./fakeApi";

// machine を渡すと、その PC を触る部品として描く
type Options = { remote?: Remote; machine?: MachineView; platform?: Platform };

// 画面の Story を偽の Api で描く。手元の PC のイベントは購読しない(noopEvents)
export function StoryProviders({
  api,
  remote,
  machine = onlyLocal,
  platform,
  children,
}: Options & { api: Api; children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <AppContextProvider api={api} remote={remote} platform={platform}>
        <MachineScope machine={machine}>{children}</MachineScope>
      </AppContextProvider>
    </QueryClientProvider>
  );
}

// Story の decorators に置く: decorators: [withApi({ tree: failing })]
export function withApi(overrides: Partial<Api> = {}, options: Options = {}): Decorator {
  const api = fakeApi(overrides);
  return (Story) => (
    <StoryProviders api={api} {...options}>
      <Story />
    </StoryProviders>
  );
}
