// Go の strings と unicode の振る舞いを写した、domain が使う文字列の補助(前の版と結果を変えないため)。
// JS の trim / toLowerCase / sort / localeCompare は、空白の文字・前後の文字を見る小文字化・UTF-16 の順で
// Go とずれるので、Go と同じ結果が要るところはここの関数を使う。

// Go の unicode.IsSpace と同じ文字を空白とみなす(JS の \s は U+0085 を含まず U+FEFF を含むのでずれる)。
export function isSpace(r: string): boolean {
  const c = r.codePointAt(0) ?? 0;
  if (c <= 0xff) {
    return c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d || c === 0x20 || c === 0x85 || c === 0xa0;
  }
  return (
    c === 0x1680 ||
    (0x2000 <= c && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

// Go の strings.TrimSpace(unicode.IsSpace の文字を前後から落とす)。
export function trimSpace(s: string): string {
  const rs = [...s];
  let start = 0;
  let end = rs.length;
  while (start < end && isSpace(rs[start] ?? "")) start++;
  while (end > start && isSpace(rs[end - 1] ?? "")) end--;
  return rs.slice(start, end).join("");
}

// Go の unicode.ToLower(1 文字を 1 文字にする単純な対応)。
// JS の toLowerCase は İ(U+0130)を i と U+0307 の 2 文字にするので、Go と同じ i にする。
function lowerRune(r: string): string {
  return r === "\u0130" ? "i" : r.toLowerCase();
}

// Go の unicode.ToUpper のうち、equalFold が使う分。2 文字以上になるもの(ß → SS など)は変えない。
function upperRune(r: string): string {
  const u = r.toUpperCase();
  return [...u].length === 1 ? u : r;
}

// Go の strings.ToLower と同じく、1 文字ずつ小文字にする。
// 文字列ごとの toLowerCase は、語末の Σ を ς にするなど前後の文字を見るので使わない。
export function toLower(s: string): string {
  let out = "";
  for (const r of s) out += lowerRune(r);
  return out;
}

// Go の unicode.SimpleFold で行き来できる文字の組(同じ「折り畳みの輪」)を 1 つの文字で代表させる。
// 大文字にしてから小文字にすると、ſ と s と S、K(U+212A)と k と K、ς と σ と Σ が同じになる。
// ı(U+0131)と İ(U+0130)は、Go ではどの文字とも折り畳まない(大文字にすると I になるが、I とは等しくない)。
// 大文字が 2 文字以上になるので大文字を経てはそろわないが、Go では折り畳む組を foldPairs に置く。
function foldRune(r: string): string {
  if (r === "\u0130" || r === "\u0131") return r;
  return foldPairs.get(r) ?? lowerRune(upperRune(r));
}

const foldPairs: ReadonlyMap<string, string> = new Map([
  ["\u1fd3", "\u0390"], // ΐ(ギリシャ文字拡張)→ ΐ
  ["\u1fe3", "\u03b0"], // ΰ(ギリシャ文字拡張)→ ΰ
  ["\ufb06", "\ufb05"], // ﬆ → ﬅ
]);

// Go の strings.EqualFold と同じく、1 文字ずつ大文字と小文字を区別せずに比べる。
export function equalFold(a: string, b: string): boolean {
  const ra = [...a];
  const rb = [...b];
  if (ra.length !== rb.length) return false;
  return ra.every((x, i) => {
    const y = rb[i] ?? "";
    return x === y || foldRune(x) === foldRune(y);
  });
}

// ファイルの名前として同じとみなされうるかを比べるための、そろえた文字列を返す。Go の写しではない。
// 大文字と小文字を区別しない APFS に合わせ、ß と ss のように文字数の変わる組と、濁点を分けて書いた文字も同じにする。
// NTFS と、大文字と小文字を区別するボリュームでは、別のファイルになる名前も同じになりうる。
export function fileNameKey(s: string): string {
  let out = "";
  for (const r of s.normalize("NFD")) out += r === "\u0131" ? r : lowerRune(r).toUpperCase();
  return out.normalize("NFD");
}

// Go の strings.Compare と同じく、コードポイントの順で比べる(負なら a が前、0 なら等しい、正なら b が前)。
// JS の < と sort は UTF-16 の単位で比べるので、絵文字と U+E000 以降の文字の順が Go と逆になる。
export function compare(a: string, b: string): number {
  const ra = [...a];
  const rb = [...b];
  for (let i = 0; i < ra.length && i < rb.length; i++) {
    const d = (ra[i]?.codePointAt(0) ?? 0) - (rb[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return d;
  }
  return ra.length - rb.length;
}
