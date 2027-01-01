// codex の -c に渡す値を TOML で書く。設定ファイルを読み書きしないので、インラインの表だけで足りる。

export type Toml = string | number | boolean | readonly Toml[] | { readonly [key: string]: Toml };

// JSON の文字列の逃がし方は、TOML の基本文字列でもそのまま読める。違いは DEL だけ(TOML は逃がさないと断る)。
function text(s: string): string {
  return JSON.stringify(s).replaceAll("\x7f", "\\u007f");
}

export function toml(v: Toml): string {
  if (typeof v === "string") return text(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (isList(v)) return `[${v.map(toml).join(",")}]`;
  return `{${Object.entries(v)
    .map(([k, x]) => `${text(k)}=${toml(x)}`)
    .join(",")}}`;
}

// Array.isArray は readonly の配列を絞れない
function isList(v: Toml): v is readonly Toml[] {
  return Array.isArray(v);
}
