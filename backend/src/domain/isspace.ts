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
