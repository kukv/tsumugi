// Electrobun 版の入口。electrobun/view を読むのはこのファイルだけ(Wails 版の入口は main.tsx)
import { QueryClientProvider } from "@tanstack/react-query";
import { Electroview } from "electrobun/view";
import React from "react";
import ReactDOM from "react-dom/client";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";
import App from "./App";
import { createElectrobunApi, maxRequestTime } from "./api/electrobun";
import { AppContextProvider } from "./app/AppProviders";
import { connectElectrobunEvents } from "./app/electrobunEvents";
import { createMessageHub } from "./app/electrobunMessages";
import { connectElectrobunWindow } from "./app/electrobunWindow";
import { platformFromUserAgent } from "./app/platform";
import { createQueryClient } from "./app/queryClient";
import "./theme/index.css";

// bun からのメッセージは hub が受け、イベントと窓の購読に配る
const hub = createMessageHub();
const rpc = Electroview.defineRPC<TsumugiRPC>({ maxRequestTime, handlers: { requests: {}, messages: hub.messages } });
new Electroview({ rpc });

const api = createElectrobunApi((method, params) => rpc.request(method, params));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <AppContextProvider
        api={api}
        events={connectElectrobunEvents(hub.subscribe)}
        windowFrame={connectElectrobunWindow(hub.subscribe)}
        platform={platformFromUserAgent(navigator.userAgent)}
      >
        <App />
      </AppContextProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
