// 画面の描画。本体の入口(main.tsx)が、bun とのつなぎ方を渡して使う
import { QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import { createElectrobunApi, type Request } from "./api/electrobun";
import type { RemoteRequest } from "./api/remote";
import App from "./App";
import { AppContextProvider } from "./app/AppProviders";
import { connectElectrobunEvents } from "./app/electrobunEvents";
import type { SubscribeMessages } from "./app/electrobunMessages";
import { connectElectrobunWindow } from "./app/electrobunWindow";
import { platformFromUserAgent } from "./app/platform";
import { createQueryClient } from "./app/queryClient";
import { createRemote } from "./app/remote";
import type { SubscribeRemoteMessages } from "./app/remoteEvents";
import { versionLabel } from "./app/version";
import "./theme/index.css";

// request は bun への要求、subscribe は bun からのメッセージの購読。remote はリモート接続の要求と購読。
// 画面を外す関数を返す
export function mount(
  root: HTMLElement,
  deps: {
    request: Request;
    subscribe: SubscribeMessages;
    remote: { request: RemoteRequest; subscribe: SubscribeRemoteMessages };
  },
): () => void {
  const api = createElectrobunApi(deps.request);
  const reactRoot = ReactDOM.createRoot(root);
  reactRoot.render(
    <React.StrictMode>
      <QueryClientProvider client={createQueryClient()}>
        <AppContextProvider
          api={api}
          remote={createRemote(deps.remote, api)}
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
  return () => reactRoot.unmount();
}
