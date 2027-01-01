// Channel は 1 人が読む、閉じられる非同期の列。容量の上限は持たない。
export class Channel<T> implements AsyncIterable<T> {
  #buf: T[] = [];
  #closed = false;
  #wake: (() => void) | undefined;

  get closed(): boolean {
    return this.#closed;
  }

  push(v: T): void {
    if (this.#closed) return;
    this.#buf.push(v);
    this.#notify();
  }

  close(): void {
    this.#closed = true;
    this.#notify();
  }

  #notify(): void {
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.#buf.length > 0) yield this.#buf.shift() as T;
      if (this.#closed) return;
      await new Promise<void>((r) => {
        this.#wake = r;
      });
    }
  }
}
