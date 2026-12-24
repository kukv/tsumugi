// Go の strings.EqualFold と同じく、1 文字ずつ大文字と小文字を区別せずに比べる。
// 文字列ごと toLowerCase すると、語末の Σ が ς になるなど 1 文字ずつの比較とずれるため。
export function equalFold(a: string, b: string): boolean {
  const ra = [...a];
  const rb = [...b];
  if (ra.length !== rb.length) return false;
  return ra.every((x, i) => {
    const y = rb[i] ?? "";
    return x === y || x.toLowerCase() === y.toLowerCase() || x.toUpperCase() === y.toUpperCase();
  });
}
