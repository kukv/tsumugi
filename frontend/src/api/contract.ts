// Api のメソッドと、Electrobun の契約(backend/src/rpc)の要求がずれないことを確かめる。
// 型だけのファイルで、実行するものは無い。食い違うと tsc が落ちる。
import type { RemoteRequests } from "../../../backend/src/rpc/remote";
import type { Result, TsumugiRPC } from "../../../backend/src/rpc/schema";
import type * as client from "./client";
import type { RemoteApi } from "./remote";

// 交差型や Omit を 1 つのオブジェクトの型に開く(開かないと、同じ形でも別の型と判定される)
type Flat<T> = T extends object ? { [K in keyof T]: Flat<T[K]> } : T;
// 両向きに等しいか。省略の印や余分な項目の違いも拾う
type Equal<A, B> = (<G>() => G extends Flat<A> ? 1 : 2) extends <G>() => G extends Flat<B> ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

type Requests = TsumugiRPC["bun"]["requests"];

export type Contract = [
  // 要求は Api のメソッドと同じ名前で、結果の中身は戻り値の型
  Assert<Equal<keyof client.Api, keyof Requests>>,
  Assert<
    Equal<
      { [K in keyof client.Api]: Result<Awaited<ReturnType<client.Api[K]>>> },
      { [K in keyof client.Api]: Requests[K]["response"] }
    >
  >,
  // リモート接続の要求。remoteCall は createMachineApi が使う
  Assert<Equal<keyof RemoteApi, Exclude<keyof RemoteRequests, "remoteCall">>>,
  Assert<
    Equal<
      { [K in keyof RemoteApi]: Result<Awaited<ReturnType<RemoteApi[K]>>> },
      { [K in keyof RemoteApi]: RemoteRequests[K]["response"] }
    >
  >,
];
