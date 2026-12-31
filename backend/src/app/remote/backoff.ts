// つなぎ直し、待ち受け、錠の試し直しの間隔。

const firstMs = 1000;
const maxMs = 60_000;

export class Backoff {
  private ms = firstMs;

  // 次に待つ長さ(ミリ秒)。呼ぶたびに倍にする。
  next(): number {
    const ms = this.ms;
    this.ms = Math.min(ms * 2, maxMs);
    return ms;
  }

  reset(): void {
    this.ms = firstMs;
  }
}
