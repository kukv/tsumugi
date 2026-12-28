// セッションのエラー。
import { findError } from "../../domain/errors";

const queuedText = "受け付けて溜めてあります。次に起動したときに届きます";

// QueuedError は、メッセージを宛先の時系列に記録して溜め置きに積んだが、まだ流していないことを表す。
// 受け付けてはいるので、呼ぶ側は失敗として扱わない(ws_msg は送り直さないよう伝える)。
// message は流せなかった理由を後ろに付ける。
export class QueuedError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(options?.cause instanceof Error ? `${queuedText}: ${options.cause.message}` : queuedText, options);
    this.name = "QueuedError";
  }
}

// isQueued は e か、その cause と AggregateError.errors を深さ優先でたどった先が QueuedError かを返す
// (AggregateError の中も見る)。たどり方は findError と同じ。
export function isQueued(e: unknown): boolean {
  return findError(e, QueuedError) !== undefined;
}
