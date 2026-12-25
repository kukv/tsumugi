import { QueryClient } from "@tanstack/react-query";

// アプリの QueryClient の設定。相手は同じ機械のバックエンド(bun)なので、サーバー向けの既定を変える
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 失敗を取り直しても結果は変わらない。すぐに失敗を見せる
        retry: false,
        refetchOnWindowFocus: false,
        // オフラインでもバックエンドは答える。既定のままだと、つながるまで取得も更新も止まる
        networkMode: "always",
        // gh の失敗の理由を、つながったらすぐ消す(networkMode を always にすると、既定では取り直さない)
        refetchOnReconnect: true,
      },
      mutations: { networkMode: "always" },
    },
  });
}
