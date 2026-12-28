import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Api, MachineView } from "../api/client";
import type { ConnectAgentEvents } from "../app/agentEvents";
import { AppContextProvider, MachineScope } from "../app/AppProviders";
import { onlyLocal } from "../app/machines";
import type { Platform } from "../app/platform";
import type { Remote } from "../app/remote";
import type { ConnectWindowFrame } from "../app/windowFrame";
import { fakeApi } from "./fakeApi";

// テストで画面を偽の Api(と偽のリモート接続・イベント・窓の状態・OS・版)で描く。machine を渡すと、その PC を触る部品として描く。テストごとに新しいキャッシュを使う
export function renderWithApi(
  ui: ReactNode,
  {
    api = fakeApi(),
    remote,
    machine = onlyLocal,
    events,
    windowFrame,
    platform,
    version,
  }: {
    api?: Api;
    remote?: Remote;
    machine?: MachineView;
    events?: ConnectAgentEvents;
    windowFrame?: ConnectWindowFrame;
    platform?: Platform;
    version?: string;
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <AppContextProvider
        api={api}
        remote={remote}
        events={events}
        windowFrame={windowFrame}
        platform={platform}
        version={version}
      >
        <MachineScope machine={machine}>{ui}</MachineScope>
      </AppContextProvider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}
