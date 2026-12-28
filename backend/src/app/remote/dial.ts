import type { Dialer } from "./channel";
import { Mailbox } from "./mailbox";

// dialBox は通信路を開く。signal が取り消されたら、開きかけの通信路も開いた通信路も閉じ、undefined を返す。
// 開けなければ投げる。
export function dialBox(dialer: Dialer, signal: AbortSignal): Promise<Mailbox | undefined> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
    dialer.dial(signal).then((channel) => {
      const box = new Mailbox(channel);
      if (signal.aborted) box.close();
      signal.addEventListener("abort", () => box.close(), { once: true });
      resolve(box);
    }, reject);
  });
}
