// 画面の描画。本体の入口(main.tsx)と E2E の入口(e2e/frontend/main.tsx)が、bun とのつなぎ方だけを変えて使う
import { QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import { createElectrobunApi, type Request } from "./api/electrobun";
import App from "./App";
import { AppContextProvider } from "./app/AppProviders";
import { connectElectrobunEvents } from "./app/electrobunEvents";
import type { SubscribeMessages } from "./app/electrobunMessages";
import { connectElectrobunWindow } from "./app/electrobunWindow";
import { platformFromUserAgent } from "./app/platform";
import { createQueryClient } from "./app/queryClient";
import { versionLabel } from "./app/version";
import "./theme/index.css";

// request は bun への要求、subscribe は bun からのメッセージの購読
export function mount(root: HTMLElement, deps: { request: Request; subscribe: SubscribeMessages }): void {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <QueryClientProvider client={createQueryClient()}>
        <AppContextProvider
          api={createElectrobunApi(deps.request)}
          events={connectElectrobunEvents(deps.subscribe)}
          windowFrame={connectElectrobunWindow(deps.subscribe)}
          platform={platformFromUserAgent(navigator.userAgent)}
          version={versionLabel(__APP_VERSION__)}
        >
          <App />
        </AppContextProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
