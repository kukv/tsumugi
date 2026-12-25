// 有るか無いかを返す値。
// 「無い」を undefined や null で返さず、ok で見分ける。
export type Maybe<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };
