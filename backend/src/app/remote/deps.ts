// 時計と保存の境界。
import type * as remote from "../../domain/remote/remote";

export interface Clock {
  now(): Date;
  // ms のあとに 1 回だけ fn を呼ぶ。返した関数で取り消す。
  after(ms: number, fn: () => void): () => void;
}

// PeerRepository は、この PC の操作を許した相手。save は同じ ID のものを置き換える。
export interface PeerRepository {
  list(): Promise<readonly remote.Peer[]>;
  save(peer: remote.Peer): Promise<void>;
  // 無ければ何もしない。
  delete(id: remote.PeerID): Promise<void>;
}

// MachineRepository は、この PC からつなぐ相手。save は同じ ID のものを置き換える。
export interface MachineRepository {
  list(): Promise<readonly remote.Machine[]>;
  save(machine: remote.Machine): Promise<void>;
  // 無ければ何もしない。
  delete(id: remote.PeerID): Promise<void>;
}

// Greeting はつながったあとに交わす、アプリの版と起動ごとの ID。
export type Greeting = { readonly version: string; readonly boot: string };
