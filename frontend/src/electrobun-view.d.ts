// electrobun/view の型のうち、main.electrobun.tsx が使う分だけ。
// 本物は backend/.hutch/devkit(Hutch が用意する。git には無い)にあり、Hutch の無い CI でも tsc が通るようにここに書く。
// tsc は常にこちらを読み、vite build --mode electrobun は vite.config.ts の alias で本物を束ねる。
// 形は devkit の api/shared/rpc.ts(ElectrobunRPCConfig)と api/browser/index.ts(Electroview)に合わせる
declare module "electrobun/view" {
  type Schema = {
    bun: { requests: Record<string, { params: unknown; response: unknown }> };
    webview: { messages: Record<string, unknown> };
  };

  type WebviewRPC<S extends Schema> = {
    request<M extends keyof S["bun"]["requests"]>(
      method: M,
      params: S["bun"]["requests"][M]["params"],
    ): Promise<S["bun"]["requests"][M]["response"]>;
  };

  export class Electroview<T> {
    constructor(config: { rpc: T });
    static defineRPC<S extends Schema>(config: {
      maxRequestTime?: number;
      handlers: {
        requests?: Record<never, never>;
        messages?: { [K in keyof S["webview"]["messages"]]?: (payload: S["webview"]["messages"][K]) => void };
      };
    }): WebviewRPC<S>;
  }
}
