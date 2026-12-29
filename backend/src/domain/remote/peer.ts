// 覚えている相手。
import type { Address } from "./address";
import type { Fingerprint } from "./code";

// host は、この PC がコードを出した相手。joiner は、この PC がコードを入れた相手で、つなぎに行くアドレスを持つ。
export type KnownPeer =
  | { readonly side: "host"; readonly fingerprint: Fingerprint; readonly name: string }
  | { readonly side: "joiner"; readonly fingerprint: Fingerprint; readonly name: string; readonly address: Address };
