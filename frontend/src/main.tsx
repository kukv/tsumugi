// 画面の入口。electrobun/view を読むのはこのファイルだけ
import { Electroview } from "electrobun/view";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";
import { maxRequestTime } from "./api/electrobun";
import { createMessageHub } from "./app/electrobunMessages";
import { mount } from "./mount";

// bun からのメッセージは hub が受け、イベントと窓の購読に配る
const hub = createMessageHub();
const rpc = Electroview.defineRPC<TsumugiRPC>({ maxRequestTime, handlers: { requests: {}, messages: hub.messages } });
new Electroview({ rpc });

mount(document.getElementById("root") as HTMLElement, {
  // Electrobun の request は、引数と結果の型を method ごとの条件型で決めるので、総称の M のままでは TS が解けない。
  // 名前と params の対応は Request の型(TsumugiRPC から作る)が守るので、ここだけ型を外してつなぐ
  request: (method, params) => rpc.request(method, params as never) as Promise<never>,
  subscribe: hub.subscribe,
});
