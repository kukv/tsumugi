// 仕事を 1 つずつ順に流す補助。app の中だけで使う。

// Serial は run に渡した仕事を、呼んだ順に 1 つずつ動かす。前の仕事が終わる(投げたときも)までは次を始めない。
// ロックを持ったまま待つところは run の中で待ち、ロックを外して待つところは run の外で待つ。
export class Serial {
  // 最後に積んだ仕事が終わると決まる Promise。投げても次へ進めるよう、失敗を飲み込んだもの
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;

  // waiting は、積んだがまだ始まっていない仕事の数。
  get waiting(): number {
    return this.queued;
  }

  // fn を前の仕事のあとに動かし、その結果を返す。fn が投げたものは、この呼び出しにだけ返る。
  run<T>(fn: () => Promise<T>): Promise<T> {
    this.queued++;
    const result = this.tail.then(() => {
      this.queued--;
      return fn();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
