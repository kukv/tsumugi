---
paths:
  - "backend/src/**/*.ts"
---

# Error Handling

## Rule

### 不在

- 無いことが普通にある値は `T | undefined` で返す。一部が無いこともある複数の値は、名前つきの `type` の項目を `T | undefined` にする。
- 無ければ困る検索は、見つからないときに `NotFoundError` を投げる。
- `null` は JSON と React の境界でだけ使う。
- 画面向けの型(`rpc/views.ts`)だけは、無い区分と文字列を `""` で表す([rpc-api](rpc-api.md))。
- 一覧は 0 件なら `[]`。ファイルがまだ無いのも 0 件。

### エラーの種類

- `domain/errors.ts` の `ValidationError`/`NotFoundError`/`ConflictError` だけを使う。承認なしに種類を足さない。
- `message` は `種類の文: 詳細`。元のエラーは `{ cause }` で持つ。
- 例外は `UnavailableError` と `UnknownOutcomeError`(ほかの PC への要求)で、前置きを付けず、決まった文にする。前置きの「いまの状態ではできません」が付くと、届いたか分からないのに、できなかったと読めてしまうため。
- 画面に出る詳細の文は、[web-ui](web-ui.md) の文言の決まり(短い です・ます、現場の言葉)に従う。

| エラー | 使う場面 |
|---|---|
| `ValidationError` | 値オブジェクトの検証や、画面・`ws_*` から来た値の形が正しくない |
| `NotFoundError` | 対象(タスク、エージェント、ワークスペース、許可確認、デフォルトブランチ)が無い |
| `ConflictError` | 今の状態と矛盾する操作。gh の失敗もこれで包む |

- 種類は `instanceof` で見分ける。包まれうるところでは `findError(e, cls)` で `cause` と `AggregateError.errors` をたどる。
- 画面に理由のほかの情報を渡したいときは、ドメインエラーの子のクラスを app に置く。決まった文のエラーは理由の定数にし、投げるたびに作る。
- 壊れた保存データは、`cause` つきの素の `Error` にする。`NotFoundError` にしない。

### 包み直し

- infra は外のエラーをドメインエラーに包み直す。
- gh の失敗は `ConflictError` で包み、git と gh の理由を残す。流したコマンドと worktree のパスは載せず、全文はログに出す。
- ドメインエラーにしないエラーに前置きを付けるときは、素の `Error` で `message` を `前置き: ${message}` にし、`{ cause }` を持たせる。
- Service はエラーを包まずに投げ直す。catch して別のエラーに詰め替えない。
- 例外は 2 つだけ。(1)業務の分かれ道で `instanceof` を見るとき。(2)素通しすると `internal` になり、利用者が手を打てる理由が隠れるとき。
- 例外を作ったら、そのメソッドのコメントに、何をどう包むかと理由を書く。

### 画面への変換

- 変換は `main/errors.ts` の `marshalError` 1 か所だけ。Service と app は `code` を選ばない。

| エラー | `code` | `message` |
|---|---|---|
| `NeedBaseError` | `need_base` | 理由。候補を `candidates` に入れる |
| `FetchFailedError` | `fetch_failed` | 理由。リポを `repos`、理由を同じ順で `reasons` に入れる |
| `UnavailableError` | `unavailable` | 決まった文。つながっていないので送っていない |
| `UnknownOutcomeError` | `unknown_outcome` | 決まった文。送ったが、実行されたか分からない |
| `ValidationError` | `validation` | 理由 |
| `ConflictError` | `conflict` | 理由 |
| `NotFoundError` | `not_found` | 決まった文 |
| それ以外 | `internal` | 決まった文。原因はログにだけ出す |

- `ConflictError` の子(`NeedBaseError`、`FetchFailedError`、`UnavailableError`、`UnknownOutcomeError`)は、先に見る。
- ほかの PC が返した `Result` は、変換し直さずにそのまま画面に返す。
- 承認なしに `code` を足さない。

## Why

- `T | undefined` なら、呼ぶ側の分岐し忘れを型検査が止める。無ければ困る検索は、投げれば理由が残り、どの呼び出しでも同じ `code` で画面に届く。
- 変換を 1 か所に集めると、エラーと `code` の対応が画面全体でそろう。
- `internal` の文を決めておけば、OS や外のコマンドの文(パスや内部の事情)が画面に出ない。
- 壊れたデータを `NotFoundError` にすると、画面は「無い」と出し、壊れたことに誰も気づかない。

## How to apply

- [ ] 無いことが普通にある値を `T | undefined` で返し、無ければ困る検索は `NotFoundError` を投げているか
- [ ] Service で別のエラーに詰め替える catch は、2 つの例外のどちらかで、メソッドのコメントに書いてあるか
- [ ] 新しいエラーの子のクラスを足したら、`marshalError` で親より先に見ているか
- [ ] `code` を決めているのは `marshalError` だけか

## 関連

- [backend-domain](backend-domain.md) / [backend-architecture](backend-architecture.md) / [rpc-api](rpc-api.md) / [web-architecture](web-architecture.md) / [web-ui](web-ui.md)
