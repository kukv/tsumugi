// 失敗のあとの片づけで出たエラーを束ねる補助。app と main で使う。

// errorText はエラーの文。
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// joinErrors は errs を束ねる。1 つならそのまま返し(instanceof と toBe で元のエラーと見分けられるよう)、
// 2 つ以上なら AggregateError にする。message はそれぞれの文を改行でつなぐ。
// errs は 1 つ以上渡す。
export function joinErrors(errs: readonly unknown[]): unknown {
  if (errs.length === 1) return errs[0];
  return new AggregateError(errs, errs.map(errorText).join("\n"));
}

// runAll は fns を順に全部動かし(途中で投げても残りを動かす)、投げたものがあれば joinErrors で束ねて投げる。
// どれも投げなければ何も投げない。
export async function runAll(fns: readonly (() => Promise<unknown>)[]): Promise<void> {
  const errs: unknown[] = [];
  for (const fn of fns) {
    try {
      await fn();
    } catch (e) {
      errs.push(e);
    }
  }
  if (errs.length > 0) throw joinErrors(errs);
}

// undoThenThrow は err で失敗したあとに undo で片づけ、err を投げる。undo も投げたら、2 つを束ねて投げる
// (片づけの失敗も失わない)。
export async function undoThenThrow(err: unknown, undo: () => Promise<unknown>): Promise<never> {
  try {
    await undo();
  } catch (e) {
    throw joinErrors([err, e]);
  }
  throw err;
}
