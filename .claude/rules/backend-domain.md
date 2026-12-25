---
paths:
  - "backend/src/domain/**/*.ts"
---

# ドメイン

## Rule

### リッチドメイン

- 業務の判断と計算は、集約と値オブジェクトのメソッドか、同じパッケージの関数に置く。何ができるかを言えるメソッドが無い集約は、メソッドを足すか概念ごと消す。
- メソッドを持つ集約はクラス(コンストラクタはフィールドの組を 1 つ受ける)、無いものは `readonly` のフィールドの `type`。
- 集約は object graph。子はそのものを持ち(`Task` は `readonly agent.Agent[]`)、ほかの集約だけを名前か ID で指す。
- 作成日時など保存のためのメタデータは集約に持たせず、`infra/filestore` の `xxxRow` に置く。

### パッケージと import

- 概念ごとに `domain/<pkg>/` を 1 つ置き、入口のファイル `<pkg>/<pkg>.ts` が出し直す(中だけで使うものがあれば、出すものを名前で挙げる)。
- ほかのパッケージとテストは入口だけを読む。パッケージの中のファイルどうしは直に読んでよい。
- 下のファイルは、入口から読んだ値を一番外の段で使わない(関数の中ならよい)。読み込みの順で TDZ になって落ちる。
- 相対の import に `.ts` を付けない。パッケージは `import * as branch from "../branch/branch"` とパッケージの名前で読み、根の助け(`errors` など)は名前を挙げて読む。
- 別の型の述語の名前がぶつかるときは、後から足す型の述語すべてに型の名前を前に付ける。

### エラーと不在

- エラーは `ValidationError`・`NotFoundError`・`ConflictError` だけ。形と使い分けは [error-handling](error-handling.md)。
- エラーの文の引用は `quote()`。`JSON.stringify` は逃がし方がずれるので使わない。
- 不在を `undefined`/`null` で表さない。値オブジェクトは `zero<型名>` と `isZero()`、ほかは `Maybe<T>`。

### 値オブジェクト

- クラスに TS の `private readonly value` を持たせる。ES の private(`#value`)は、bun の `toEqual` が見ずに違う値を等しいとするので使わない。
- コンストラクタは private にし、作るのは `newXxx`/`parseXxx`/`zeroXxx` だけ。作るときに確かめ、失敗は `ValidationError`。
- 比べるのは `equals`。`===` で比べない。`Map` のキーは `toString()`。テストでは値オブジェクトも集約も `toEqual` で比べてよい。
- 公開 API に素の `string`/`number` を使わない決まりの例外は、真偽値・`Date`・`signal` と、CLI・git・GitHub・プロセスとの間の素の値。
- 例外を足すのは、確かめる決まりが無い値だけ。ほかの値と照らし合わせないと決まらない決まりは、照らし合わせる関数で確かめる。

### 集約と更新

- 新しい集約は名前つきのファクトリで作り、ID は引数で受ける。
- フィールドは公開の `readonly`、配列は `readonly T[]`。更新は新しい値を返し、元の値も配列も変えない。
- 不変条件に反する操作は投げる。

### 区分

- 文字列の union と定数と述語を同じモジュールに置く。
- 区分の意味を表す述語は、呼ぶ所が無くても消さない。
- `parseXxx` は保存する区分にだけ置く。
- `""` が区分の値の 1 つなら union に入れて定数を置く。「この項目では使わない」だけなら union に入れず、フィールドと述語を `Kind | ""` にする。

### 文字列

- 文字の数はコードポイントで数える(`[...s].length`)。`s.length` で数えない。
- ずれやすい文字のテストは `strings.test.ts` に置く。

### 時刻と JSON

- domain の型に `toJSON` を持たせない。JSON にするときは、domain の外で `toString()` やフィールドから素の値に詰め替える。
- 時刻は `Date`、長さはミリ秒の `number`、CLI から届く JSON は `unknown`。

### パス

- `fspath.isAbs` は、Windows ではドライブ文字か UNC で始まるものだけを絶対とみなす。Mac でも `path.win32` を渡して確かめる。

### 層をまたぐ決まり

- 公開 API の型、区分を `===` で比べないこと、`strings.ts`、`Maybe` の決まりは [backend-architecture](backend-architecture.md) が持つ。

### 依存の境界

- 本体(`.test.ts` でないファイル)が読むのは `domain/` だけ。例外は `fspath` の `node:path`。
- npm・`Bun`・`bun:*`・`process` を使わない。`globalThis` から使うのは `crypto` だけ。
- `boundary.test.ts` が確かめる。確かめを変えたら、見本のテストがまだ全部を捕まえることを見る。例外を足す前に利用者に聞く。

## Why

- 貧血にすると判断が Service や main に流れ出し、同じ決まりが何か所にも書かれる。
- 値オブジェクトを通せば確かめた値だけが流れ、ID の取り違えを型で防げる。確かめる決まりの無い値は、包んでも確かめが空になる。
- `===` が散らばると、区分を足すたびに比べる所を全部探すことになる。
- `s.length` は UTF-16 の単位なので、絵文字で 1 ずれる。JS の `trim`/`toLowerCase`/`sort`/`localeCompare` は、空白とみなす文字・小文字化・UTF-16 の順・言語の設定で `strings.ts` の結果とずれる。
- domain が外を読むと、業務の決まりが外の都合で変わる。

## How to apply

- [ ] 新しい判断を集約か値オブジェクトに置いたか
- [ ] 公開 API に素の `string`/`number` を足していないか。足すなら、確かめる決まりが無いか
- [ ] 区分や値オブジェクトを `===` で比べていないか
- [ ] 文字の数と比べ方に `strings.ts` を使ったか

## 関連

- [error-handling](error-handling.md) / [backend-architecture](backend-architecture.md) / [testing](testing.md)
- [docs/design.md](../../docs/design.md)
