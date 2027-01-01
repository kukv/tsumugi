// 鍵と、覚えた相手の記録を保存する境界。
import type { Fingerprint, KnownPeer } from "../../domain/remote/remote";
import type { Identity } from "./transport";

export type Saved = { readonly identity: Identity | undefined; readonly peers: readonly KnownPeer[] };

export interface Repository {
  // 保存したものを読む。まだ何も無ければ identity は undefined、peers は 0 件。フォルダは作らない。
  load(): Promise<Saved>;
  // 初めての鍵を保存する。既にあれば(読めないものも)上書きせずに投げる。
  saveIdentity(i: Identity): Promise<void>;
  // 1 件を足すか、同じ指紋のものを置き換える。鍵がまだ無ければ、何も書かずに投げる。
  savePeer(p: KnownPeer): Promise<void>;
  // 1 件を消す。無ければ何もしない。
  removePeer(f: Fingerprint): Promise<void>;
  // 鍵と相手の記録を、中身を読まずに消す(壊れていても消せる)。無いものは飛ばす。錠のファイルは残す。
  clear(): Promise<void>;
}

// 鍵の置き場所を使ってよいのは、同時に 1 つの tsumugi だけにする錠。
export interface Lock {
  // 取れたら true。別の tsumugi が持っていれば false。すでに持っていれば true。
  acquire(): Promise<boolean>;
  // 外す。持っていなければ何もしない。
  release(): Promise<void>;
}
