// 仕事を 1 つずつ順に流す補助(Go の sync.Mutex に当たる)。app の中だけで使う。

// Serial は run に渡した仕事を、呼んだ順に 1 つずつ動かす。前の仕事が終わる(投げたときも)までは次を始めない。
// Go がロックを持ったまま待っていたところは run の中で待ち、ロックを外して待っていたところは run の外で待つ。
export class Serial {
  // 最後に積んだ仕事が終わると決まる Promise。投げても次へ進めるよう、失敗を飲み込んだもの
  private tail: Promise<void> = Promise.resolve();

  // fn を前の仕事のあとに動かし、その結果を返す。fn が投げたものは、この呼び出しにだけ返る。
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => fn());
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
