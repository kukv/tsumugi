---
paths:
  - "backend/src/**/*.ts"
---

# Error Handling

バックエンドのエラー設計と「不在」の表し方。全層に適用する。

## Rule

### `undefined` や `null` で「不在」を返さない

- 単一値の検索は値を返し、見つからなければ `NotFoundError` を投げる(`new NotFoundError(\`task ${id.toString()}\`)`)。
- domain / app の公開 API で `undefined` や `null` を「無い」の意味で返さない。有無は空の値(`zero<型名>` と `isZero()`)か `Maybe<T>`(`domain/maybe.ts`)で表す([ts-domain](ts-domain.md) の「不在」)。
- 一覧は 0 件なら `[]` を返す。エラーにしない。まだファイルが無いのも 0 件として扱う(`infra/filestore` の `TimelineRepository` の `list`)。
- どうしても `undefined` を「不在」の意味で返したい場合は、**事前にユーザに理由を示して承認を得る**。勝手に導入しない。
- `infra/filestore` の `xxxRow` は JSON の形を写すためのものなので対象外。

### ドメインエラー

`backend/src/domain/errors.ts` の `DomainError` の子の 3 種を使う。新しい種類を勝手に増やさない(増やすときはユーザの承認を得る)。`message` は `種類の文: 詳細`(`new ValidationError("詳細")` の `message` は `"入力が正しくありません: 詳細"`)。元のエラーは `{ cause }` で持つ。

| エラー | 使う場面 |
|---|---|
| `ValidationError` | 値オブジェクトの検証失敗、画面や `ws_*` の道具から来た値の形式不正(タスク名、ブランチ名、リポのパス等) |
| `NotFoundError` | 対象が無い(タスク、エージェント、ワークスペース、待っていない許可確認の ID、デフォルトブランチが分からない) |
| `ConflictError` | 状態と矛盾する操作(未コミット・未 push があるタスクを閉じる、同じ名前のブランチやディレクトリがすでにある、オーケストレーターやブランチの無いエージェントの成果を調べる、もうブランチのあるエージェントが `ws_branch` を呼ぶ、PR がもうあるかコミットが無いのに PR を作る、GitHub でないリポジトリで PR を作る、置き場所が決まる前にワークスペースを作る、置き場所のディレクトリを作れない、origin が無い、エージェントを起動しない場合 = Git Bash が見つからない・Claude Code の版が 2.1.295 より古いか読めない)。push と、PR を扱う gh(ホストを確かめる `gh auth status` を含む)の失敗もこれで包む |

- 種類は `instanceof` で見分ける。包まれていることがあるところ(`cause` や `AggregateError` の中)では `errors.ts` の `findError(e, cls)` で、`cause` と `AggregateError.errors` を深さ優先でたどる。
- 画面に理由以外の情報も渡したいときは、ドメインエラーの子のクラスを app に置く(`app/task/service.ts` の `NeedBaseError` は候補のブランチ `candidates` を持つ `ConflictError` の子)。決まった文言のエラーは、理由の文字列の定数にして、投げるたびに作る([ts-app](ts-app.md) の「エラー」)。
- `infra` は外のエラーをドメインエラーに包み直す(ディレクトリがすでにある → `ConflictError`、git でも gh でもデフォルトブランチが分からない → `NotFoundError`)。push の失敗(`infra/git/outcome.ts`)と、PR を調べる・作る gh の失敗(`infra/github`)は、git と gh の理由を残して `ConflictError` で包む。素通しすると `internal` になり、利用者に理由(ログインしていない、push が拒まれた等)が見えないため。push の理由は、git とフックの出力(標準出力も含む)の終わりの 10 行だけにし、流したコマンドと worktree の場所は入れない。全文は `console.error` でログに残す。
- サービスはエラーを包まずに投げ直す(`await` をそのまま通す)。catch して別のエラーに詰め替えない。
- 例外: 業務上の分岐に使う場合は `instanceof` で見てよい(`task.Service` の `create` は `defaultBranch` の `NotFoundError` を見て、リモートのブランチを候補にした `NeedBaseError` を投げる)。
- 例外: `task.Service` の `create` は `Git.fetch` の失敗を、失敗したリポとそれぞれの理由を全部並べた `FetchFailedError`(`ConflictError` の子)に包み直す。素通しすると `internal` になり、利用者に理由が見えないため。取り消されたときは包まずに `signal.reason` を投げる。
- 例外: `task.Service` の `close` は、全員を引退させたあとでタスクを消し終えるまでに失敗したとき、元のエラーを「途中で止まりました。もう一度閉じてください」の `ConflictError`(`cause` に元のエラー)で包み直す。素通しすると `internal` になり、引退したまま誰にも送れないことと、閉じ直せば片づくことが利用者に見えないため。
- 例外: `session.Manager` の `deliver` は、記録して溜め置きに積んだがまだ流していないときだけ `QueuedError`(`app/session/errors.ts`。ドメインエラーではない)を投げる(次に起動したときに届くので、送り手は送り直さない)。起動か送信に失敗したときは `new QueuedError({ cause })` で包む。`orchestration.Service` はこれを `isQueued(e)` で見て分ける。`message` は包んだまま投げ(`ws_msg` は受け付けたと答える)、`spawn` は「エージェントを作ったが指示を溜めてある / 届けられなかった。`ws_spawn` をやり直さない」の文の `Error`(`cause` に元のエラー)で包み、`sendFromUser` は利用者の文をエージェントに送れたら、オーケストレーターへの知らせの失敗(`QueuedError` でも記録の前でも)はログに残すだけで成功にする(送り直しによる二重の配達を防ぐ)。
- 例外: 昇格のあとの引き継ぎ(`app/orchestration/handoff.ts`)は、オーケストレーターへの引き継ぎが溜まっただけ(`QueuedError`)なら成功にする(次に起動したとき、溜まっていた分に続けて、新しく送るメッセージより先に流れる)。最初の指示の `send` は `QueuedError` を投げない(起動や送信の失敗をそのまま投げる。起動に失敗したときは、文を会話に残さない)ので、失敗はすべて失敗として扱う。それ以外でオーケストレーターへの引き継ぎか最初の指示を届けられなかったら、「オーケストレーターは付きましたが、<何>を渡せませんでした。オーケストレーターの会話で、続きを指示してください」を `HandoffError`(`ConflictError` の子で、`cause` に元のエラー。`message` はログ向けに原因まで含み、画面に出す文は `userMessage()`)で投げる。今のエージェントへの知らせの失敗はログに残すだけにする。昇格は取り消せず、素通しすると `internal` になって、利用者に続け方が見えないため。`main/service.ts` の `promoteTask` はこのエラーを投げず、昇格したタスクと一緒に `warning`(`userMessage()` の文だけ。`HandoffError` でなければ「引き継ぎ」を渡せなかった旨の同じ形の文。原因はログにだけ残す)として返す(エラーにすると、ダイアログが開いたまま残り、もう一度押すと「もうオーケストレーターがいます」になるため)。
- 例外: `orchestration.Service` の `spawn` と `message` は、指示や本文が空白だけなら `ValidationError` で断る(宛先に「［X より］」だけが流れるのを防ぐ。`spawn` はエージェントを作る前に断る)。
- 壊れた保存データのように `NotFoundError` と取り違えてはいけないエラーは、ドメインエラーにせず、素の `Error` に元のエラーを `{ cause }` で持つ(`infra/filestore` で検証に失敗した行)。

### 画面への変換

- エラーから画面への変換は `backend/src/main/errors.ts` の `marshalError` 1 か所だけで行う。`main/rpc.ts` の受け手は、サービスのメソッドが投げたものをすべて `errorMarshaler(設定の Service)` に通す(呼ばれるたびに今のリポジトリの置き場所を読んで `marshalError` に渡す。`need_base` の見出しに使う。読めなければ見出しは絶対パス)。サービスのメソッド・app で `code` を決めない。
- 返す形は `rpc/schema.ts` の `ApiErrorBody`(`{ code, message }`。`need_base` には、置き場所からの見出し `repo`、本体の絶対パス `repoPath`(画面が選んだリポと突き合わせる)、`candidates`、`fetch_failed` には `repos` と、同じ順の理由の `reasons` が付く)。受け手はこれを `Result` の `error` に入れて返す。

| エラー | `code` | `message` |
|---|---|---|
| `NeedBaseError` | `need_base` | 理由を出し、候補のブランチを `candidates` に入れる |
| `FetchFailedError` | `fetch_failed` | 失敗したリポとそれぞれの理由を出し、リポを `repos`、理由を同じ順で `reasons` に入れる(画面は `message` を読み解かない) |
| `ValidationError` | `validation` | 理由を出す |
| `ConflictError` | `conflict` | 理由を出す(利用者が 1 人のデスクトップアプリなので理由を隠す必要がない) |
| `NotFoundError` | `not_found` | 固定文言(「見つかりません」) |
| それ以外 | `internal` | 固定文言(「予期しないエラーが起きました」)。原因はログにだけ出す |

- `NeedBaseError` と `FetchFailedError` は `ConflictError` の子なので、`ConflictError` より先に `findError` で判定する。
- 画面は `ApiError` の `code` で受ける([web-architecture](web-architecture.md))。新しい `code` を勝手に増やさない(増やすときはユーザの承認を得る)。

## Why

- `undefined` で「無い」を返すと、呼び出し側が分岐し忘れても気付きにくい。投げれば無視できず、不在の理由も残る。
- 変換を 1 か所に集めると、エラーと `code` の対応が画面全体で揃い、新しいエラーの扱いもそこを見れば分かる。
- `internal` だけ文言を固定するのは、OS や外部コマンドのエラー文(パスや内部の事情)を画面に出さないため。原因はログで追う。
- サービスで詰め替えると、エラーの種類が層ごとに増えて追えなくなる。
- 壊れたデータを `NotFoundError` にすると、画面は「無い」と表示し、データが壊れていることに誰も気づかない。

## How to apply

✅ `throw new NotFoundError(\`task ${id.toString()}\`)` / サービスは `return this.deps.tasks.find(id, signal)` のように投げたものを通す / `marshalError` で `findError(e, NeedBaseError)` を `findError(e, ConflictError)` より先に書く
❌ `find(...)` が見つからないときに `undefined` を返す / サービスのメソッドで `code` を組み立てて返す / サービスで `NotFoundError` を `ConflictError` に詰め替える / 壊れた行のエラーを `NotFoundError` で投げ、ドメインエラーとして外に漏らす。

## 関連

- rule: [ts-domain](ts-domain.md) / [ts-app](ts-app.md) / [ts-infra](ts-infra.md) / [ts-main](ts-main.md) / [rpc-api](rpc-api.md)
