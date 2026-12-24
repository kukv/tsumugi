// app のテストで共有する、投げっぱなしの仕事を流し切る補助(Go の synctest.Wait に当たる)。
// テストを持たない補助。テストのファイルからだけ import する。

// settle はマイクロタスクを流し切る。
// フェイクはどれもマイクロタスクで決まるので、マクロタスクを 1 つ待てば、止められていない仕事は全部進み終える。
// タイマーや I/O を使うフェイクでは流し切れないので、そのときは Recorder.waitFor で待つ。
export function settle(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
