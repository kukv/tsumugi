// 段階 6 で本物の RPC に替えるまでの仮の入口
import { QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppContextProvider } from "./app/AppProviders";
import { platformFromUserAgent } from "./app/platform";
import { createQueryClient } from "./app/queryClient";
import { fakeApi } from "./testing/fakeApi";
import "./theme/index.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <AppContextProvider api={fakeApi()} platform={platformFromUserAgent(navigator.userAgent)}>
        <App />
      </AppContextProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
