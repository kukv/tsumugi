---
paths:
  - "internal/desktop/**/*.go"
  - "frontend/bindings/**"
  - "backend/src/rpc/**"
---

# Desktop API

画面との契約(`internal/desktop` の公開メソッドとその型)と、Wails のサービスの書き方。

## Rule

### 契約が正本

- 画面との契約の正本は `internal/desktop` の公開メソッドとその型(`Service` のメソッドと、`TaskView` などの画面向けの型)。画面から呼ぶ操作・渡す値・返す値を変えるときは、まずここを書き換える。
- 書き換えたら `mise run gen`(`wails3 generate bindings -clean=true -ts -i`。`Taskfile` の `generate:bindings` と同じ引数)で `frontend/bindings/` を作り直し、生成物をコミットする。
- 生成物を手で書き換えない。CI は再生成して `git diff --exit-code` で差分を検査する。`wails3 build` / `wails3 dev` も同じものを生成するので、ビルドのあとに `frontend/bindings/` に差分が出たら再生成し忘れ。
- エラーは `MarshalError` が返す `{ code, message }` に揃える(`main.go` は `ErrorMarshaler(設定の Service)` で渡す。変換は `error-handling.md`)。
- TS 版(Electrobun)の契約の正本は `backend/src/rpc/`(`schema.ts` の `TsumugiRPC` と、`views.ts` の画面向けの型)。段階 8 で Wails 版を外すまで両方を持ち、変えるときは両方を同じ形に変える(`frontend/src/api/contract.ts` が食い違いを tsc で見つける)。画面の側の実装は `frontend/src/api/electrobun.ts`(要求)、`app/electrobunMessages.ts`・`electrobunEvents.ts`・`electrobunWindow.ts`(メッセージ)、`main.electrobun.tsx`(`Electroview` につなぐ。要求の上限 `maxRequestTime` は `Infinity`)。

### サービスのメソッド

- `desktop.Service` が画面から呼べるメソッドを持つ。メソッドは `service.go`、画面向けの型と変換は `views.go`、エラーの変換は `errors.go`、イベントの発行は `publisher.go`、OS の通知と Dock(Windows はタスクバー)のバッジは `notifier.go`、エージェントの起動の組み立ては `spec.go` に置く。
- メソッドは薄く保つ: 画面から来た `string` を `NewXxx` / `ParseID` で値オブジェクトにする(検証エラーはそのまま返す)→ app を呼ぶ → 画面向けの型(`TaskView` 等)に詰める。業務判定を書かない。
- 引数と戻り値は画面向けの型と `string` / `bool` / `int` / `[]string` にする。domain と app の型をバインディングに出さない。
- エラーは `return ..., err` で返すだけ。`code` への変換は `MarshalError` に任せる。
- メソッドは `ctx` を受けない。中で `context.Background()` を使ってよい。
- `Settings()` / `SaveLocations` は設定のメソッド。`SaveLocations` はワークスペースの置き場所を作って置き場所を保存し、まだなら既存のワークスペースを取り込む。`SettingsView.Ready` が偽の間、画面は初回の設定画面だけを出す。取り込み(`workspacedir.Scan`)は `.git` のあるフォルダをワークスペースにせず、画面はワークスペースの置き場所の中にリポジトリがあれば「始める」「保存」を押せなくする(リポジトリの数は画面だけで確かめ、Go は見ない)。
- `Repos()` は置き場所の下で見つかったリポジトリを、選べないものも理由(`Problem`)つきで返す。`Path`(本体の絶対パス)が `CreateTaskInput` に渡す値で、`Label` は置き場所からの見出し。置き場所が決まる前は `[]`。
- `CheckLocation(path)` はフォルダがあるかとリポジトリの数を返す(無いフォルダはエラーにしない)。`SuggestedRepoRoot()` は置き場所の候補(`ghq root`。分からなければ空)、`PickFolder()` は OS のフォルダ選択で選んだ絶対パス(取り消したら空)を返す。
- `AgentView.Repo` は置き場所からの見出し、`AgentView.RepoPath` は本体の絶対パス(リポを選ぶ画面と突き合わせる)。オーケストレーターはどちらも空。
- `CloseWorkspace(name, removeDir)` はワークスペースを閉じる。中にタスクが残っていれば `ErrConflict`(閉じない)。`removeDir` が真で、ディレクトリの中がリンクと空の `tasks/` だけなら消す。ほかのファイルがあれば消さず、`WorkspaceClosedView` の `DirKept` と `Dir` で返す。画面は先に、タスクごとに `CloseTask` を呼ぶ。
- `RenameTask(taskID, title)` はタスクの表示名を変える(ブランチ名と作業ディレクトリは変えない)。前後の空白は落とし、空なら表示名を外してタスク名の表示に戻す。制御文字と 100 文字超は `ErrValidation`。保存のあと `task:changed` を出す。
- `Commands(agentID)` はそのエージェントで使えるスラッシュコマンドとスキル。自分の一覧が無ければ最後に取れた一覧、それも無ければ `[]`。ID の形が悪いときだけエラー。
- `TaskView.Name` は作ったときのタスク名(ブランチ名ではない。ブランチ名は `AgentView.Branch` で、まだ切っていなければ空)、`TaskView.Title` は画面に出す表示名(付けていなければ `Name` と同じ。domain の `Task.DisplayName` が決める)。
- `Changes(agentID)` / `PullRequest(agentID)` / `CreatePullRequest(agentID)` は成果欄のメソッド。どれも、オーケストレーターの ID か、まだブランチの無いエージェントの ID なら `ErrConflict`。
  - `Changes` は `origin/<Base>` からのコミット済みの差分の量と、未コミットのファイルの数を返す(fetch はしない)。`CanOpenPullRequest` は進んだコミットがあるかだけで、PR がもうあるかは見ない。
  - `PullRequest` はエージェントのブランチの PR と、レビューと CI のまとめを返す。PR が無いのはエラーにせず、`Exists` を偽にしてほかの項目を空にする。エージェントを作るより前の PR は無いものとして扱う(domain の `outcome.Pick` が選ぶ)。GitHub のリポジトリでなければ、エラーにせず `NotHosted` を真にする(`Exists` は偽)。
  - `CreatePullRequest` は push してから PR を作る。進んだコミットが無いとき、PR がもうあるとき(マージ済みと閉じたものも含む)、GitHub のリポジトリでないときは、push せずに `ErrConflict`。確かめたあとにコミットが消えたときも `ErrConflict` だが、ブランチは push 済みのまま残る。イベントは出さないので、画面が取り直す。

### 派生値は Go で計算して返す

- エージェントの状態、時系列の項目(作業のまとまり、道具の入力と出力の対応)、許可確認の状態(`pending` / `allow` / `deny` / `expired`)は domain(`agent.Status`、`timeline.Build`)で計算し、画面向けの型(`AgentView.Status`、`ItemView`)に入れて返す。画面に計算させない。
- 新しい派生値が要るときも、domain に足して返す。

### 一覧は空でも `[]`

- 一覧は `make([]TaskView, 0, len(ts))` のように長さ 0 の非 nil スライスで作る(nil は JSON で `null` になる)。画面向けの型の中の一覧(`Agents`、`Repos`、`Tasks`、`Tools`、`Uncommitted`、`RepoRoots`)も同じ。

### Wails のイベント

- 記録や状態の変化は `desktop.Publisher`(`app.Publisher` の実装)だけが画面に送る。`AgentEventAppended` → `agent:event` に `{agentId, kind}`、`AgentStatusChanged` → `agent:status` に `{agentId, status}`、`TaskChanged`(`ws_spawn` でエージェントが増えた、`ws_branch` でブランチを切った、ソロから昇格した、表示名が変わった)→ `task:changed` に `{taskId}`(画面はツリーを取り直す)。
- OS の通知が押されたら、窓を前面に出してから `attention:open` に `{taskId, agentId, requestId}`(`desktop.RequestData`)を載せて送る(`main.go` が `desktop.NewNotifier` に渡す関数)。画面はその確認の位置を開く。
- 窓の出来事の `window:covered` は `main.go` が出す。中身は、全画面で macOS の帯が画面の上端を隠す高さ(px の数値。隠れていなければ 0)。Windows では出ない。
- app の出来事のイベントには ID と種類だけを載せ、中身は載せない。画面はクエリを無効化して取り直す(時系列の組み立てを Go の `timeline.Build` の 1 か所に保つため)。

## Why

- 契約を Go の型 1 つに決めて TS の型を生成すると、Go と画面の食い違いが型検査で見つかる。生成物をコミットして CI で差分を見れば、再生成し忘れも防げる。
- 派生値を Go で計算すると、ロジックが domain の 1 か所に保たれ、TS に同じ規則を書き写さずに済む。
- サービスのメソッドにロジックを置かないことで、画面との境界の都合と業務の規則が混ざらない。

## How to apply

✅ `views.go` の型を変える → `mise run gen` → 画面を直す → 生成物ごとコミット
❌ `frontend/bindings/` を手で直す / サービスのメソッドで状態の文言や許可確認の状態を決める / `task.Task` をそのまま返してバインディングに domain の型を出す / 一覧を `var vs []TaskView` のまま返す。

## 関連

- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) 「ビルダーに任された点の決定」・Task 14 / [docs/superpowers/plans/2026-12-22-ui-redesign.md](../../docs/superpowers/plans/2026-12-22-ui-redesign.md)(`CloseWorkspace`) / [docs/superpowers/plans/2026-12-22-ui-polish.md](../../docs/superpowers/plans/2026-12-22-ui-polish.md)(`RenameTask`)
- rule: [error-handling](error-handling.md) / [go-architecture](go-architecture.md) / [web-architecture](web-architecture.md)
