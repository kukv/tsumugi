// つなぐ相手(ほかの PC と WSL)の一覧と、それを足す部品の境目。
import type { Dialer } from "../../app/remote/channel";
import type { ConnectorDeps } from "../../app/remote/connector";
import type { DistroView, MachineKind } from "../../rpc/remote";

// MachineSpec はつなぐ相手 1 台。id は手元の一覧の中で重ならないこと。name は見出しに出す名前。
// authenticate と restricted は ConnectorDeps と同じ。WSL は、確かめずに plainCodec を返し、操作を限らない。
// dialLimitMs はつながるのを待つ上限。省けばほかの PC 向けの既定(WSL は起動に時間が掛かるので長くする)。
export type MachineSpec = {
  readonly id: string;
  readonly kind: Exclude<MachineKind, "local">;
  readonly name: string;
  readonly dialer: Dialer;
  readonly authenticate: ConnectorDeps["authenticate"];
  readonly restricted: boolean;
  readonly dialLimitMs?: number;
};

// Machines はつなぐ相手の一覧。足すとすぐにつなぎ始め、切れたらつなぎ直し続ける。
// 返した関数で外す(つながりを切り、返事を待っている要求を終わらせる)。何度呼んでもよい。どちらも投げない。
export interface Machines {
  add(m: MachineSpec): () => void;
}

// Distros は、設定に出す WSL のディストリビューション。Windows でなければ list は空を返す。
// set は使うかを保存し、Machines に足すか外す。
export interface Distros {
  list(): Promise<DistroView[]>;
  set(name: string, on: boolean): Promise<void>;
}
