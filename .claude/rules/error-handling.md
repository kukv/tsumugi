---
paths:
  - "**/*.go"
---

# Error Handling

Go のエラー設計と「不在」の表し方。全層に適用する。

## Rule

### 「nil かつエラー無し」を返さない

- 単一値の検索は `(T, error)` を返す。見つからなければ `domain.ErrNotFound` を `%w` で包んだエラーを返す(`fmt.Errorf("%w: task", domain.ErrNotFound)`)。
- domain / app の公開 API で「nil の `*T`、エラーも nil」という返し方をしない。有無は値オブジェクトのゼロ値か `(T, bool)` で表す(`go-domain.md`)。
- 一覧は 0 件なら空のスライスを返す。エラーにしない。まだファイルが無いのも 0 件として扱う(`TimelineRepository.List`)。
- どうしても nil を「不在」の意味で返したい場合は、**事前にユーザに理由を示して承認を得る**。勝手に導入しない。
- `infra/filestore` の `xxxRow` は JSON の形を写すためのものなので対象外。

### ドメインエラー

`domain/errors.go` の 3 種を `%w` で包んで使う。新しい種類を勝手に増やさない(増やすときはユーザの承認を得る)。

| エラー | 使う場面 |
|---|---|
| `domain.ErrValidation` | 値オブジェクトの検証失敗、画面や `ws_*` の道具から来た値の形式不正(タスク名、ブランチ名、リポのパス、ターミナルのコマンド等) |
| `domain.ErrNotFound` | 対象が無い(タスク、エージェント、ワークスペース、待っていない許可確認の ID、デフォルトブランチが分からない) |
| `domain.ErrConflict` | 状態と矛盾する操作(未コミット・未 push があるタスクを閉じる、同じ名前のブランチやディレクトリがすでにある、ターミナルで操作中のエージェントに送る、セッション ID の無いエージェントをターミナルで開く、オーケストレーターやブランチの無いエージェントの成果を調べる、もうブランチのあるエージェントが `ws_branch` を呼ぶ、PR がもうあるかコミットが無いのに PR を作る、GitHub でないリポジトリで PR を作る、置き場所が決まる前にワークスペースを作る、置き場所のディレクトリを作れない、origin が無い、エージェントを起動しない場合 = Git Bash が見つからない・フックが働くことを確かめられない・Claude Code の版が 2.1.295 より古いか読めない)。push と、PR を扱う gh(ホストを確かめる `gh auth status` を含む)の失敗もこれで包む |

- 画面に理由以外の情報も渡したいときは、ドメインエラーを `Unwrap` で返す型を app に置く(`task.NeedBaseError` は候補のブランチ `Candidates` を持ち、`Unwrap()` は `domain.ErrConflict`)。決まった文言のエラーは、ドメインエラーを包んだ変数にする(`session.ErrInTerminal` は `domain.ErrConflict` を包む)。
- `infra` は外のエラーをドメインエラーに包み直す(ディレクトリがすでにある → `ErrConflict`、git でも gh でもデフォルトブランチが分からない → `ErrNotFound`)。push の失敗(`infra/git`)と、PR を調べる・作る gh の失敗(`infra/github`)は、git と gh の理由を残して `ErrConflict` で包む。素通しすると `internal` になり、利用者に理由(ログインしていない、push が拒まれた等)が見えないため。push の理由は、git とフックの出力(標準出力も含む)の終わりの 10 行だけにし、流したコマンドと worktree の場所は入れない。全文は `slog` でログに残す。
- Service はエラーを `return err` で素通しする。catch して別のエラーに詰め替えない。
- 例外: 業務上の分岐に使う場合は `errors.Is` で見てよい(`task.Service.Create` は `DefaultBranch` の `ErrNotFound` を見て、リモートのブランチを候補にした `*NeedBaseError` を返す)。
- 例外: `task.Service.Create` は `Git.Fetch` の失敗を、失敗したリポとそれぞれの理由(git の失敗の文)を全部並べた `*task.FetchFailedError`(`Unwrap()` は `domain.ErrConflict`)に包み直す。素通しすると `internal` になり、利用者に理由が見えないため。ctx が取り消されたときは包まずに `ctx.Err()` を返す。
- 例外: `task.Service.Close` は、全員を引退(`Retire`)させたあとでタスクを消し終えるまでに失敗したとき、元のエラーを「途中で止まりました。もう一度閉じてください」と `domain.ErrConflict` で包み直す(元のエラーも `%w` で包むので `errors.Is` で見られる)。素通しすると `internal` になり、引退したまま誰にも送れないことと、閉じ直せば片づくことが利用者に見えないため。
- 例外: `session.Manager.Deliver` は、記録して溜め置きに積んだがまだ流していないときだけ `session.ErrQueued` を返す(次に起動したときに届くので、送り手は送り直さない)。起動か送信に失敗したときは `ErrQueued` で包み、宛先がターミナルで操作中のときは `ErrQueued` を包んだ `session.ErrQueuedInTerminal` を返す。`orchestration.Service` はこれを `errors.Is` で見て分ける。`Message` は包んだまま返し(`ws_msg` は受け付けたと答え、ターミナルで操作中なら、アプリに戻ったときに届くと伝える)、`Spawn` は「エージェントを作ったが指示を溜めてある / 届けられなかった。`ws_spawn` をやり直さない」の文で包み、`SendFromUser` は利用者の文をエージェントに送れたら、オーケストレーターへの知らせの失敗(`ErrQueued` でも記録の前でも)はログに残すだけで成功にする(送り直しによる二重の配達を防ぐ。ターミナルで操作中で溜めただけのときはログにも残さない)。
- 例外: `orchestration.Service.Handoff` は、昇格したあとの引き継ぎで、オーケストレーターへの引き継ぎ(`Deliver`)が溜まっただけ(`session.ErrQueued`)なら成功にする(次に起動したとき、溜まっていた分に続けて、新しく送るメッセージより先に流れる)。最初の指示の `Send` は `ErrQueued` を返さない(起動や送信の失敗をそのまま返す。起動に失敗したときは、文を会話に残さない)ので、失敗はすべて失敗として扱う。それ以外でオーケストレーターへの引き継ぎか最初の指示を届けられなかったら、「オーケストレーターは付きましたが、<何>を渡せませんでした。オーケストレーターの会話で、続きを指示してください」を `orchestration.HandoffError`(`errors.Is` で `domain.ErrConflict` と元のエラーの両方に一致する。`Error()` はログ向けに原因まで含み、画面に出す文は `UserMessage()`)で返す。今のエージェントへの知らせの失敗はログに残すだけにする。昇格は取り消せず、素通しすると `internal` になって、利用者に続け方が見えないため。`desktop.Service.PromoteTask` はこのエラーを返さず、昇格したタスクと一緒に `Warning`(`UserMessage()` の文だけ。`HandoffError` でなければ「引き継ぎ」を渡せなかった旨の同じ形の文。原因はログにだけ残す)として返す(エラーにすると、ダイアログが開いたまま残り、もう一度押すと「もうオーケストレーターがいます」になるため)。
- 例外: `orchestration.Service` の `Spawn` と `Message` は、指示や本文が空白だけなら `domain.ErrValidation` で断る(宛先に「［X より］」だけが流れるのを防ぐ。`Spawn` はエージェントを作る前に断る)。
- 壊れた保存データのように `ErrNotFound` と取り違えてはいけないエラーは `%v` で包む(`infra/filestore` で検証に失敗した行)。

### 画面への変換

- エラーから画面への変換は `internal/desktop/errors.go` の `MarshalError` 1 か所だけで行う。`main.go` は `desktop.ErrorMarshaler(設定の Service)` を `application.ServiceOptions` の `MarshalError` に渡し、サービスのメソッドが返したエラーはすべてここを通る(`ErrorMarshaler` は、呼ばれるたびに今のリポジトリの置き場所を読んで `MarshalError` に渡す。`need_base` の見出しに使う。読めなければ見出しは絶対パス)。サービスのメソッド・app で `code` を決めない。
- 返す形は `{ code, message }` の JSON で統一する(`need_base` には、置き場所からの見出し `repo`、本体の絶対パス `repoPath`(画面が選んだリポと突き合わせる)、`candidates`、`fetch_failed` には `repos` と、同じ順の理由の `reasons` が付く)。

| エラー | `code` | `message` |
|---|---|---|
| `*task.NeedBaseError` | `need_base` | 理由を出し、候補のブランチを `candidates` に入れる |
| `*task.FetchFailedError` | `fetch_failed` | 失敗したリポとそれぞれの理由を出し、リポを `repos`、理由を同じ順で `reasons` に入れる(画面は `message` を読み解かない) |
| `domain.ErrValidation` | `validation` | 理由を出す |
| `domain.ErrNotFound` | `not_found` | 固定文言(「見つかりません」) |
| `domain.ErrConflict` | `conflict` | 理由を出す(利用者が 1 人のデスクトップアプリなので理由を隠す必要がない) |
| それ以外 | `internal` | 固定文言(「予期しないエラーが起きました」)。原因はログにだけ出す |

- `*task.NeedBaseError` と `*task.FetchFailedError` は `domain.ErrConflict` を `Unwrap` するので、`ErrConflict` より先に `errors.As` で判定する。
- 画面は `ApiError` の `code` で受ける(`web-architecture.md`)。新しい `code` を勝手に増やさない(増やすときはユーザの承認を得る)。

## Why

- 「nil かつエラー無し」は呼び出し側が分岐し忘れても型が教えてくれない。エラーで返せば無視できず、不在の理由も残る。
- 変換を 1 か所に集めると、エラーと `code` の対応が画面全体で揃い、新しいエラーの扱いもそこを見れば分かる。
- `internal` だけ文言を固定するのは、OS や外部コマンドのエラー文(パスや内部の事情)を画面に出さないため。原因はログで追う。
- Service で詰め替えると、エラーの種類が層ごとに増えて追えなくなる。
- 壊れたデータを `ErrNotFound` にすると、画面は「無い」と表示し、データが壊れていることに誰も気づかない。

## How to apply

✅ `return task.Task{}, fmt.Errorf("%w: task", domain.ErrNotFound)` / Service は `if err != nil { return err }` / `MarshalError` で `errors.As(err, &needBase)` を `errors.Is(err, domain.ErrConflict)` より先に書く
❌ `func Find(...) (*task.Task, error)` で `nil, nil` を返す / desktop のメソッドで `code` を組み立てて返す / Service で `ErrNotFound` を `ErrConflict` に詰め替える / 壊れた行のエラーを `%w` で包み、ドメインエラーとして外に漏らす。

## 関連

- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 5・Task 7・Task 14
- rule: [go-architecture](go-architecture.md) / [go-domain](go-domain.md) / [desktop-api](desktop-api.md)
