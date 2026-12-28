---
paths:
  - "backend/src/**/*.ts"
  - "backend/testserver/**"
  - "backend/scripts/**"
  - "frontend/{src,e2e}/**/*.{ts,tsx}"
---

# TypeScript の書き方

バックエンドと画面に共通の決まり。

## Rule

### 区分

- 区分はリテラルの union にし、値にはリテラルを直に書く(`===` の比較でも `case` でも)。union の型を付けた定数(`export const statusIdle: Status = "idle"`)は置かない。
- 値ごとの分岐は `switch` にし、`default` に `x satisfies never;` と書いて網羅を型で確かめる(`x` は、判別共用体ならその値、ほかは `switch` に渡した式)。変数への代入も `void` も使わない。
- 区分の述語は、2 つ以上の値をまとめるか、名前に業務の意味があるときだけ置く。

### 型とコード

- 項目の組が種類で変わる型は、判別共用体にする。例外は画面向けの型(`rpc/views.ts`。[rpc-api](rpc-api.md))。
- 使われないコードは消す。

## Why

- 区分を足したとき、網羅を確かめた `switch` なら、直す所を型検査が挙げる。union の型を付けた定数は `case` で型を絞れず、全部の値を書いても網羅の確かめが型エラーになる。リテラルは union の型が確かめるので、書き間違いも型検査で見つかる。
- 判別共用体なら、その種類に無い項目を読む間違いも型で止まる。

## How to apply

- [ ] 区分の `switch` の `default` に `satisfies never` があるか
- [ ] 区分の値の定数や、1 つの値を比べるだけの述語を足していないか
- [ ] 自分の変更で使われなくなったコードを残していないか

## 関連

- [backend-architecture](backend-architecture.md) / [backend-domain](backend-domain.md) / [rpc-api](rpc-api.md) / [web-architecture](web-architecture.md)
