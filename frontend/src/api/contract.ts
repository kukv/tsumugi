// Wails の bindings を使う client.ts の型と、Electrobun の契約(backend/src/rpc)の型がずれないことを確かめる。
// 型だけのファイルで、実行するものは無い。食い違うと tsc が落ちる。
import type * as rpc from "../../../backend/src/rpc/views";
import type { Result, TsumugiRPC } from "../../../backend/src/rpc/schema";
import type * as client from "./client";

// 交差型や Omit を 1 つのオブジェクトの型に開く(開かないと、同じ形でも別の型と判定される)
type Flat<T> = T extends object ? { [K in keyof T]: Flat<T[K]> } : T;
// 両向きに等しいか。省略の印や余分な項目の違いも拾う
type Equal<A, B> =
  (<G>() => G extends Flat<A> ? 1 : 2) extends <G>() => G extends Flat<B> ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

type Requests = TsumugiRPC["bun"]["requests"];

export type Contract = [
  Assert<Equal<client.AgentView, rpc.AgentView>>,
  Assert<Equal<client.TaskView, rpc.TaskView>>,
  Assert<Equal<client.WorkspaceView, rpc.WorkspaceView>>,
  Assert<Equal<client.WorkspaceClosedView, rpc.WorkspaceClosedView>>,
  Assert<Equal<client.ToolView, rpc.ToolView>>,
  Assert<Equal<client.OptionView, rpc.OptionView>>,
  Assert<Equal<client.QuestionView, rpc.QuestionView>>,
  Assert<Equal<client.ItemView, rpc.ItemView>>,
  Assert<Equal<client.CommandView, rpc.CommandView>>,
  Assert<Equal<client.AnswerInput, rpc.AnswerInput>>,
  Assert<Equal<client.BlockerView, rpc.BlockerView>>,
  Assert<Equal<client.ChangesView, rpc.ChangesView>>,
  Assert<Equal<client.PullRequestView, rpc.PullRequestView>>,
  Assert<Equal<client.SettingsView, rpc.SettingsView>>,
  Assert<Equal<client.LocationsInput, rpc.LocationsInput>>,
  Assert<Equal<client.LocationView, rpc.LocationView>>,
  Assert<Equal<client.RepoOptionView, rpc.RepoOptionView>>,
  Assert<Equal<client.CreateTaskInput, rpc.CreateTaskInput>>,
  Assert<Equal<client.PromoteTaskInput, rpc.PromoteTaskInput>>,
  Assert<Equal<client.PromoteResult, rpc.PromoteResultView>>,
  // 要求は Api のメソッドと同じ名前で、結果の中身は戻り値の型
  Assert<Equal<keyof client.Api, keyof Requests>>,
  Assert<
    Equal<
      { [K in keyof client.Api]: Result<Awaited<ReturnType<client.Api[K]>>> },
      { [K in keyof client.Api]: Requests[K]["response"] }
    >
  >,
];
