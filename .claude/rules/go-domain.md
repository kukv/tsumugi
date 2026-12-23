---
paths:
  - "internal/domain/**/*.go"
---

# Go Domain

`internal/domain` はリッチドメインモデル指向。データの写し(貧血モデル)にしない。集約は object graph を持ち、ビジネスロジックは集約・値オブジェクトのメソッドとして書く。

## Rule

### リッチドメイン

- ビジネスロジックは domain に置く: ブランチ名の検証(`branch.NewName`。`git check-ref-format --branch` と同じ規則)、タスク名の検証とディレクトリ名(`task.NewName` / `task.Name` の `DirName`)、タスクのディレクトリ(`task.DirFor`)、タスクのブランチ名の決め方(`Task.ResolveBranch`)、閉じられるかの判定(`Task.Blockers` / `Task.RequireClosable`)、エージェントの状態の遷移(`Status.Next`)と状態の意味(`Status.IsRunning` / `Status.CanSend`)、時系列を画面の項目に組む規則(`timeline.Build`)、フックの判定(`guard.Decide`)、入力欄から使えるコマンドの判定と一覧の選び方(`Command.IsUsable` / `command.Prefer`)、ターミナルのコマンドの展開(`TerminalCommand.Expand`)、置き場所の検証(`settings.NewLocations`)、リポジトリを選べるかの判定と見出し(`repo.Judge` / `repo.Label`)、origin の URL の読み方(`outcome.ParseOriginURL`)。
- 集約に「なぜ存在するか / 何ができるか」を言えるメソッドが無いなら貧血。メソッドを持たせるか概念ごと削る。
- 集約は object graph。子を ID で持たず子そのものを持つ(`task.Task` は `[]agent.Agent` を持つ。エージェントの ID の列ではない)。別の集約を指すときだけ名前や ID で持つ(`Task.Workspace` は `workspace.Name`)。
- 作成日時などの永続化メタは集約に持たせない(`infra/filestore` の `xxxRow` に留める)。
- 外部ライブラリは標準ライブラリと `github.com/google/uuid` だけ。それ以外が要りそうならユーザに確認する。

### 値オブジェクト

- 集約の ID は `type ID uuid.UUID`(`task.ID` / `agent.ID`。`NewID` で UUIDv7、`ParseID` で検証付き変換)。名前・パスなどは非公開フィールドの struct(`branch.Name`、`task.Name`、`repo.Path`、`fspath.Abs`、`workspace.Name`、`agent.Name`、`agent.SessionID`、`settings.TerminalCommand`)にし、`NewXxx(raw) (Xxx, error)` で生成時に検証する。検証失敗は `domain.ErrValidation` を `%w` で包む。
- 生の値は `String()` / `Name()` のような取り出しメソッドで返す。フィールドを公開しない。
- **domain / app の公開メソッドの引数・戻り値は値オブジェクトと集約で表し、生の `string` / `int` を引き回さない**。例外は次のとおり:
  - 判定結果の `bool`(`IsClean()` / `IsSolo()` / `IsZero()` 等。VO で包まない)、時刻の `time.Time`、`context.Context`。
  - **CLI から届く記録の中身**(本文、道具の入力と出力、CLI が振った ID)。検証する規則がないので `string` / `json.RawMessage` のまま持つ: `timeline.Event` の `Text` / `SessionID` / `ToolUseID` / `ToolName` / `Input` / `Output` / `RequestID`、`timeline.Question` の各フィールド、`guard.Request` の各フィールド、`guard.Scope` の各フィールド(hook が `fspath.Abs` で検証してから渡す。`fspath.Abs` は動いている OS で絶対パスかを決めるので、Mac 上で Windows の書き方を確かめられないため)、`guard.StyleOf` の引数と `guard.PathStyle` の `Canon` / `Key` / `IsAbs` の引数と戻り値(CLI から届くパスの生の文字列を、書き方に合わせてそろえるため)、`session.Manager` の `Send` の `text`、`RespondPermission` と `AnswerQuestion` の `requestID`、`command.Command` の各フィールド(CLI が知らせるスラッシュコマンドとスキルの名前・説明・引数のヒント)。
  - **AskUserQuestion への答え**(質問の文 → 答え)。規則は「どの質問にも空でない答えがある」ことで、質問の組と照らし合わせないと決められないため、値オブジェクトにせず `timeline.AnsweredInput` で検証する: `timeline.Event` の `Answers`、`session.Manager` の `AnswerQuestion` の `answers`。
  - **git やプロセスとの間の生の値**: `task.Dirtiness` の `Uncommitted`(ファイル名)と `Unpushed`(件数)、`session.StartOptions` の `Env`(`K=V`)と `SystemPrompt` / `Model`、起動時の警告文、`outcome.Changes` の件数、コミットの件名(`outcome.Git` の `CommitSubjects`)、`settings.TerminalCommand.Expand` の `quoted`(infra/terminal が、コマンドを動かす OS のシェルの規則で引用したスクリプトのパス。domain が検証する規則は無い)。
  - **GitHub との間の生の値**: `outcome.PullRequest` の `Number` / `URL` / `Title`、`outcome.Check` の `Name`、PR を作るときの題と本文(`outcome.GitHub` の `CreatePullRequest`)、origin の URL から取る host / owner / name(`outcome.ParseOriginURL` と `outcome.NewRemote`)。
  - **`ws_*` の道具から届く、リポの指し方**: `task.Task.FindCheckout` の `ref`。チェックアウトの名前(`br-cluster`)かリポの本体の絶対パス(`/Users/me/src/br-cluster`)のどちらでもよく、1 つの値オブジェクトでは表せないため `string` のまま受け、チェックアウトの一覧と照らし合わせて引く。
  - 例外を足すときは、検証する規則が本当にないかを確かめる。規則があるなら値オブジェクトにする。ほかの値と照らし合わせないと決められない規則(AskUserQuestion への答えなど)は、照らし合わせる側の関数で検証する。
- 一覧は型付き要素のスライス・map で返してよい(`[]agent.Agent`、`[]repo.Path`、`map[fspath.Abs]task.Dirtiness`)。要素とキーは VO・集約にし、上の例外以外で `[]string` や `map[string]int` にしない。
- 「有無」を持つ値は、ゼロ値と `IsZero()` を持つ値オブジェクト(`branch.Name`、`agent.SessionID`、`fspath.Abs`)か、`(T, bool)` の comma-ok(`Agent.Session()`)で表す。`*T` で有無を表さない。

### 区分(enum 相当)

- 区分は `type Status string` と定数で定義し、`ParseXxx` で保存された文字列を検証して戻す(`agent.Status`、`task.Mode`、`timeline.Kind` / `Role` / `Outcome` / `ItemKind` / `PermissionStatus`)。
- **区分の判定は区分の型の述語メソッドで表し、外側で `==` 比較しない**。`a.Status == agent.StatusWaiting` と書かず `a.Status.IsWaiting()` と書く。複数の値にまたがる意味も述語にする(`IsRunning()` は starting / idle / working / waiting、`CanSend()` は terminal 以外)。判定の所在を区分に集めると、区分を増やしたときの影響が区分の中に閉じる。
- **区分の意味を表す述語は、呼び出し元が無くても消さない**(`Status.IsStarting()` / `Kind.IsSession()` 等)。参照ゼロでもデッドコード扱いしない。
- 述語が足りなければ、外側で比較する前に区分の型に足す。

### 不変更新と生成

- 新しい集約は名前の付いたコンストラクタ関数で作る(`task.CreateSolo`、`agent.New`、`workspace.Open`)。ID は引数で受け取る(採番は app に注入した `NewTaskID` / `NewAgentID` が行い、テストで固定できる)。
- 更新メソッドは値レシーバで受け、コピーを書き換えて新しい値を返す(`func (a Agent) WithSession(s SessionID) Agent`)。呼び出し元の値は変えない。
- スライスを持つ集約はコピーを書き換える前に `slices.Clone` する(`Task.ReplaceAgent`)。元の値とスライスの中身を共有したまま書き換えない。
- 不変条件に反する操作はエラーを返す(`Task.ReplaceAgent` で知らない ID は `domain.ErrNotFound`、`Task.RequireClosable` で未コミット・未 push があれば `domain.ErrConflict`)。

### パッケージ

- 概念ごとにパッケージを分ける(`fspath` / `repo` / `branch` / `workspace` / `agent` / `task` / `settings` / `timeline` / `outcome` / `guard` / `command`)。ドメインエラーは `domain/errors.go` に集める。

## Why

- 貧血モデルにすると判定が Service や desktop に流れ出し、同じ規則が何か所にも書かれる。
- 値オブジェクトを公開 API に通すと、検証済みの値しか流れず、引数の取り違え(タスクの ID とエージェントの ID、ブランチ名とワークスペース名等)が型で防げる。
- CLI から届く記録は CLI の都合で形が決まり、tsumugi が守らせる規則がない。包んでも検証が空になるだけなので、生のまま運ぶ。
- `==` 比較を外に散らすと、区分を増やしたときにすべての比較箇所を探すことになる。述語はその区分が表すべき意味そのものなので、今呼ばれていなくても残す。
- コピーを書き換えて返せば呼び出し元の値は壊れない。スライスは Go の値コピーでも中身を共有するので、Clone しないと元の集約まで書き換わる。

## How to apply

✅ `if !a.Status.CanSend() { ... }` / `if err := t.RequireClosable(d); err != nil { return err }` / `agents := slices.Clone(t.Agents); agents[i] = a`
❌ `if a.Status == agent.StatusTerminal` / 公開メソッドが `branch string` や `repo string` を受ける / `Task` が `AgentIDs []agent.ID` だけを持ち、Service で引き直して判定する / `t.Agents[i] = a` を Clone せずに行う。

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.3〜6.6 節
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 3・Task 4
- rule: [go-architecture](go-architecture.md) / [error-handling](error-handling.md) / [testing](testing.md)
