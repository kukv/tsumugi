// セッションのエラー(Go の internal/app/session/manager.go の ErrQueued に当たる)。

const queuedText = "受け付けて溜めてあります。次に起動したときに届きます";

// QueuedError は、メッセージを宛先の時系列に記録して溜め置きに積んだが、まだ流していないことを表す。
// 受け付けてはいるので、呼ぶ側は失敗として扱わない(ws_msg は送り直さないよう伝える)。
// message は Go の fmt.Errorf("%w: %w", ErrQueued, err) と同じく、流せなかった理由を後ろに付ける。
export class QueuedError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(options?.cause instanceof Error ? `${queuedText}: ${options.cause.message}` : queuedText, options);
    this.name = "QueuedError";
  }
}

// isQueued は e か、その cause をたどった先が QueuedError かを返す(Go の errors.Is(err, ErrQueued))。
// cause が輪になっていても止まるよう、たどったものを覚える。
export function isQueued(e: unknown): boolean {
  const seen = new Set<unknown>();
  for (let cur = e; cur instanceof Error && !seen.has(cur); cur = cur.cause) {
    if (cur instanceof QueuedError) return true;
    seen.add(cur);
  }
  return false;
}
