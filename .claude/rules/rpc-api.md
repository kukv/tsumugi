---
paths:
  - "backend/src/rpc/**"
  - "backend/src/main/{service,views,errors,publisher,rpc}.ts"
  - "frontend/src/api/**"
---

# RPC API

## Rule

### 契約が正本

- 画面との契約の正本は `backend/src/rpc/`(`schema.ts` の `TsumugiRPC` と `views.ts` の画面向けの型)。操作・渡す値・返す値を変えるときは、まずここを変える。生成の手順は無い。
- 画面は `rpc/` を `import type` で読む。`frontend/src/api/contract.ts` が、画面の `Api` と `TsumugiRPC` のずれを tsc で見つける。
- `rpc/` は型と定数だけを置き、外(npm と `node:` も)を import しない。`maxRequestTime` は `Infinity`。
- 要求の結果は `Result<T>`。エラーは `main/errors.ts` の `errorMarshaler` が作る(変換は [error-handling](error-handling.md))。

### サービスのメソッド

- `main/service.ts` のメソッドは薄く保つ: 画面から来た `string` を値オブジェクトにする(確かめのエラーはそのまま投げる)→ app を呼ぶ → 画面向けの型に詰める。業務の判断を書かない。
- 引数と戻り値は画面向けの型と素の値だけ。domain と app の型を契約に出さない。
- エラーは投げるだけ。`code` を選ばない。
- メソッドとフィールドに固有の振る舞いは、`main/service.ts` と `rpc/views.ts` のコメントに書く。ここには書かない。

### 派生値は domain で計算して返す

- エージェントの状態、時系列の項目、許可確認の状態は domain で計算し、画面向けの型に入れて返す。画面で計算しない。新しい派生値も domain に足す。

### 画面向けの型は平らにする

- `rpc/views.ts` の型は判別共用体に分けず、どの種類でも同じ項目を持たせる。当てはまらない区分は `""` にし、型は `Speaker | ""` のように書く。無い文字列も `""` にする。
- これは `rpc/views.ts` の型だけの例外。domain と app では、判別共用体([typescript](typescript.md))と `T | undefined`([error-handling](error-handling.md))を使い、`main/views.ts` で詰め替える。

### 一覧は空でも `[]`

- 画面向けの型の一覧は、0 件でも `[]` で返す。`null`/`undefined` にしない。画面はこれを当てにし、`[]` にそろえ直さない。

### 画面へのメッセージ

- app の出来事を画面に送るのは `main/publisher.ts` の `Publisher` だけ。
- メッセージには ID と種類だけを載せ、中身は載せない。画面はクエリを無効化して取り直す。

## Why

- 契約を `rpc/` の型 1 つに決めて画面が `import type` で読めば、食い違いが型検査で見つかる。生成の手順が無いので、生成し忘れも起きない。
- 派生値を domain で計算すれば、規則が 1 か所に保たれ、画面に書き写さずに済む。
- メソッドに業務の判断を置かなければ、境界の都合と業務の規則が混ざらない。
- メッセージに中身を載せなければ、時系列の組み立てが domain の 1 か所に残る。

## How to apply

- [ ] 契約を変えるとき、`rpc/views.ts` → `main/views.ts` の変換 → 画面、の順に直し、`mise run typecheck` と `cd frontend && bunx tsc` を流したか
- [ ] 画面の側に契約の型を写していないか
- [ ] Service のメソッドで、状態の文言や許可確認の状態を決めていないか
- [ ] domain の型(`task.Task` など)をそのまま返していないか。一覧を `undefined` で返していないか
- [ ] メソッドに固有の振る舞いを足したら、そのメソッドのコメントに書いたか

## 関連

- [typescript](typescript.md) / [error-handling](error-handling.md) / [backend-architecture](backend-architecture.md) / [web-architecture](web-architecture.md)
- [docs/design.md](../../docs/design.md)
