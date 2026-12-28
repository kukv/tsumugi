// コアを、つながった相手(ほかの PC、WSL の親のプロセス)に見せる。
import type { Endpoint } from "../../app/remote/channel";
import type { RemotePushes } from "../../rpc/remote";
import type { ApiErrorBody, Result } from "../../rpc/schema";
import type { Core } from "../core";
import { requestData } from "../notifier";

const closedError: ApiErrorBody = { code: "conflict", message: "接続が切れています" };
const unknownError: ApiErrorBody = { code: "conflict", message: "この操作は使えません" };

// coreEndpoint は、つながるたびにコアへの接続を 1 つ作る Endpoint を返す。
// 通知とバッジは相手の PC で出すので、中身を push で送る。
// 窓が前にあるかはこちらでは分からないので、いつも前にあるとみなす。相手は、窓が後ろのあいだ setViewing に "" を送る。
export function coreEndpoint(core: Pick<Core, "connect">): Endpoint {
  return {
    open(push) {
      const tell = <K extends keyof RemotePushes>(name: K, payload: RemotePushes[K]): void => push(name, payload);
      const connection = core.connect({
        send: push,
        focused: () => true,
        notifier: {
          notify: async (n) => tell("notice", { ...requestData(n.request), title: n.title, body: n.body }),
          withdraw: async (r) => tell("withdraw", requestData(r)),
        },
        badge: { setCount: async (count) => tell("badge", { count }) },
      });
      connection.start();
      // 名前は相手から届くので、Map で引く(constructor などを受け手とみなさない)。値の形は受け手が確かめる
      const handlers = new Map(
        Object.entries(connection.handlers) as [string, (params: unknown) => Promise<Result<unknown>>][],
      );
      let closed = false;
      return {
        async call(method, params) {
          // 閉じたあとの要求を断るのは、Connection を使う側の役目
          if (closed) return { ok: false, error: closedError };
          const handler = handlers.get(method);
          return handler === undefined ? { ok: false, error: unknownError } : handler(params);
        },
        close() {
          closed = true;
          return connection.close();
        },
      };
    },
  };
}
