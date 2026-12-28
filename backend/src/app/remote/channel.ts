// リモートセッションの、通信路と受け手の境界の型。
// 接続の手順(認証、再接続、送り直し)はこの上に書き、何で運ぶか(WebSocket、WSL の標準入出力)を知らない。

// Channel は文字列を送った順に運ぶ 1 本の通信路。1 回の send が 1 回の onMessage に当たる。
// 受け手はどちらも 1 つだけ結ぶ。結ぶ前に届いたものと、結ぶ前に閉じたことは、結んだときに渡す。
// 閉じたあとの send は捨てる(投げない)。close は何度呼んでもよく、onClose は 1 回だけ呼ぶ。
export interface Channel {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

// Dialer は相手への通信路を開く。開けなければ投げる。呼ぶたびに新しい通信路を開く。
export interface Dialer {
  dial(signal?: AbortSignal): Promise<Channel>;
}

// Endpoint は、つながった相手に見せるコア。認証が済んだ接続ごとに open する。
// push は相手へ送るもの(TsumugiRPC の webview.messages と RemotePushes の名前と中身)で、待たず、投げない。
export interface Endpoint {
  open(push: (name: string, payload: unknown) => void): Session;
}

// Session は接続 1 つ分の受け手。
export interface Session {
  // call は TsumugiRPC の要求を 1 つ流し、その Result を返す。reject しない。
  // 許した操作かは、呼ぶ前に確かめておく。
  call(method: string, params: unknown): Promise<unknown>;
  close(): Promise<void>;
}
