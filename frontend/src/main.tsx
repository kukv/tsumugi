// 画面の入口。electrobun/view を読むのはこのファイルだけ
import { QueryClientProvider } from "@tanstack/react-query";
import { Electroview } from "electrobun/view";
import React from "react";
import ReactDOM from "react-dom/client";
import { version } from "../../backend/package.json";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";
import { createElectrobunApi, maxRequestTime } from "./api/electrobun";
import App from "./App";
import { AppContextProvider } from "./app/AppProviders";
import { connectElectrobunEvents } from "./app/electrobunEvents";
import { createMessageHub } from "./app/electrobunMessages";
import { connectElectrobunWindow } from "./app/electrobunWindow";
import { platformFromUserAgent } from "./app/platform";
import { createQueryClient } from "./app/queryClient";
import { versionLabel } from "./app/version";
import "./theme/index.css";

// bun からのメッセージは hub が受け、イベントと窓の購読に配る
const hub = createMessageHub();
const rpc = Electroview.defineRPC<TsumugiRPC>({ maxRequestTime, handlers: { requests: {}, messages: hub.messages } });
new Electroview({ rpc });

// Electrobun の request は、引数と結果の型を method ごとの条件型で決めるので、総称の M のままでは TS が解けない。
// 名前と params の対応は Request の型(TsumugiRPC から作る)が守るので、ここだけ型を外してつなぐ
const api = createElectrobunApi((method, params) => rpc.request(method, params as never) as Promise<never>);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <AppContextProvider
        api={api}
        events={connectElectrobunEvents(hub.subscribe)}
        windowFrame={connectElectrobunWindow(hub.subscribe)}
        platform={platformFromUserAgent(navigator.userAgent)}
        version={versionLabel(version)}
      >
        <App />
      </AppContextProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
