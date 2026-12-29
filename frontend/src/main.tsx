// 画面の入口。electrobun/view を読むのはこのファイルだけ
import { Electroview } from "electrobun/view";
import type { LocalRPC } from "../../backend/src/rpc/remote";
import { maxRequestTime } from "./api/electrobun";
import { createMessageHub } from "./app/electrobunMessages";
import { mount } from "./mount";

// bun からのメッセージは hub が受け、イベントと窓の購読に配る
const hub = createMessageHub();
const rpc = Electroview.defineRPC<LocalRPC>({ maxRequestTime, handlers: { requests: {}, messages: hub.messages } });
new Electroview({ rpc });

// Electrobun の request は、引数と結果の型を method ごとの条件型で決めるので、総称の M のままでは TS が解けない。
// 名前と params の対応は Request と RemoteRequest の型(LocalRPC の要求から作る)が守るので、ここだけ型を外してつなぐ
const request = (method: keyof LocalRPC["bun"]["requests"], params: unknown) =>
  rpc.request(method, params as never) as Promise<never>;

mount(document.getElementById("root") as HTMLElement, {
  request,
  subscribe: hub.subscribe,
  remote: { request, subscribe: hub.subscribe },
});
