// 有るか無いかを返す値(Go の comma-ok の (T, bool) に当たる)。
// 「無い」を undefined や null で返さず、ok で見分ける。
export type Maybe<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };
