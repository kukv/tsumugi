// 覚えている相手。
import type { Address } from "./address";
import type { Fingerprint } from "./code";

// issued は、この PC がコードを出して許した(相手を待ち受ける)。address は、この PC がコードを入れたときの
// つなぎ先(相手につなぎに行く)。両方持つことがある。どちらも無い相手は、型で作れない。
// acceptsSend は、その相手からこの PC への送信を許すか。
export type KnownPeer = {
  readonly fingerprint: Fingerprint;
  readonly name: string;
  readonly acceptsSend: boolean;
} & (
  | { readonly issued: true; readonly address: Address | undefined }
  | { readonly issued: false; readonly address: Address }
);

// アドレスだけを替える。アドレスの役が無い相手に足すかは、呼ぶ側が確かめる。
export function changeAddress(old: KnownPeer, address: Address): KnownPeer {
  return { ...old, address };
}

export function allowSend(old: KnownPeer, allow: boolean): KnownPeer {
  return { ...old, acceptsSend: allow };
}

// 役は足すだけで消さない。片方を消すと、途中の切断や保存の失敗で 2 台の記録が食い違い、
// どちらからもつながらなくなる。

export function withIssued(old: KnownPeer | undefined, fingerprint: Fingerprint, name: string): KnownPeer {
  return { fingerprint, name, issued: true, address: old?.address, acceptsSend: old?.acceptsSend ?? false };
}

export function withAddress(
  old: KnownPeer | undefined,
  fingerprint: Fingerprint,
  name: string,
  address: Address,
): KnownPeer {
  const acceptsSend = old?.acceptsSend ?? false;
  return old?.issued === true
    ? { fingerprint, name, issued: true, address, acceptsSend }
    : { fingerprint, name, issued: false, address, acceptsSend };
}
