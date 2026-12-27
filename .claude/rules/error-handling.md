---
paths:
  - "backend/src/**/*.ts"
---

# Error Handling

## Rule

### 不在

- 単一値の検索で見つからないときは `NotFoundError` を投げる。`undefined`/`null` で不在を返さない。
- 一覧は 0 件なら `[]`。ファイルがまだ無いのも 0 件。
- `undefined` を「不在」の意味で返したいときは、先に理由を示して利用者の承認を得る。
- `infra/filestore` の `xxxRow` は対象外。

### エラーの種類

- `domain/errors.ts` の `ValidationError`/`NotFoundError`/`ConflictError` だけを使う。承認なしに種類を足さない。
- `message` は `種類の文: 詳細`。元のエラーは `{ cause }` で持つ。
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
| `ValidationError` | `validation` | 理由 |
| `ConflictError` | `conflict` | 理由 |
| `NotFoundError` | `not_found` | 決まった文 |
| それ以外 | `internal` | 決まった文。原因はログにだけ出す |

- `NeedBaseError` と `FetchFailedError` は `ConflictError` の子なので、先に見る。
- 承認なしに `code` を足さない。

## Why

- 不在を `undefined` で返すと、呼ぶ側が分岐し忘れても気づかない。投げれば無視できず、理由も残る。
- 変換を 1 か所に集めると、エラーと `code` の対応が画面全体でそろう。
- `internal` の文を決めておけば、OS や外のコマンドの文(パスや内部の事情)が画面に出ない。
- 壊れたデータを `NotFoundError` にすると、画面は「無い」と出し、壊れたことに誰も気づかない。

## How to apply

- [ ] 検索のメソッドは、見つからないときに `NotFoundError` を投げているか
- [ ] Service で別のエラーに詰め替える catch は、2 つの例外のどちらかで、メソッドのコメントに書いてあるか
- [ ] 新しいエラーの子のクラスを足したら、`marshalError` で親より先に見ているか
- [ ] `code` を決めているのは `marshalError` だけか

## 関連

- [backend-domain](backend-domain.md) / [backend-architecture](backend-architecture.md) / [rpc-api](rpc-api.md) / [web-architecture](web-architecture.md) / [web-ui](web-ui.md)
