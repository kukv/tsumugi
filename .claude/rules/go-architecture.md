---
paths:
  - "**/*.go"
---

# Go Architecture

Go の層と依存方向、サービス・イベント発行・Repository と外部境界の置き場所、DI の規約。

## Rule

### 配置

- Wails の標準の配置(直下の `main.go`、`frontend/`、`build/`、`Taskfile.yml`)は変えない。テンプレートが入れたビルドの仕組み(`build/` と `Taskfile.yml`)にも手を入れない。
- Go のコードは直下の `main.go` と `internal/` に置く。

### 層と依存方向

```
desktop(Wails のサービス・画面向けの型・エラー変換・Wails のイベント発行)   wsapi(ws の MCP サーバーからの要求を Unix ソケットで受ける入口)
  │                                                                          │
  ▼                                                                          ▼
app(ユースケース = Service / session.Manager、Repository / 外部境界の interface、Event / Publisher)
  ▲
  │
infra(filestore = state.json と events/*.jsonl、git = git(デフォルトブランチの問い合わせにだけ gh も使う)、github = origin の判定と gh の PR、ghq = `ghq root` を調べるだけ、reposcan = 置き場所の下のリポジトリを探す、workspacedir、claude = Claude CLI の起動・停止・起動前の確認、plugin = 同梱プラグイン、terminal、shellenv = ログインシェルの環境変数(Windows では何もしない)、macwindow = 信号ボタンの位置と全画面の帯(macOS だけ)、logfile = ログのファイル)

domain(集約・値オブジェクト・ドメインエラー・フックの判定 guard)← どの層からも参照してよい
config(OS ごとの場所 = AppSupportDir / LogDir)← main と infra が参照する
hook(`tsumugi hook` の入口)→ domain/guard だけを使う
mcp(`tsumugi mcp` = 同梱プラグインの MCP サーバー ws の入口)→ wsproto と go-sdk だけを使う
wsproto(ソケットの JSON の形と `Call`)← wsapi と ws の MCP サーバー(`tsumugi mcp`)が共有する。標準ライブラリだけを使う
```

- 依存は `desktop → app ← infra`、`wsapi → app`。`domain` は `domain` 自身と標準ライブラリ・`github.com/google/uuid` 以外を import しない。`app` は `domain` と `app` だけを import する。
- `app` は `infra` / `desktop` / `config` / `hook` / `mcp` を import しない。`desktop` は `infra` と `config` を import しない(実装を名指しするのは `main.go` だけ)。`infra` は `desktop` と `hook` と `mcp` を import しない。
- Wails(`github.com/wailsapp/wails`)を import するのは `desktop` と `main.go` だけ。
- `config` は `domain` の値オブジェクト(`fspath.Abs`)だけを使う葉。OS(macOS と Windows)によって変わる部分(パス、プロセスの起動と停止、ターミナルで開く、ログインシェル)は `config` と `infra/*` の内側にまとめ、`xxx_windows.go` と `xxx_unix.go`(先頭に `//go:build !windows`)に分けて、外に見える関数と型を同じにする。`main.go`・`app`・`domain` には `runtime.GOOS` の分岐もビルドタグも置かない。例外は `wsapi` のソケットの権限(`perm_unix.go` / `perm_windows.go`。`wsapi` は `infra` を import しないので、そこに置く)。ガードのパスの書き方は、OS ではなく worktree のパスの形で `domain/guard` が選ぶ。
- `wsapi` は `desktop` と同じ向きの入口で、`app`・`domain`・`wsproto` だけを import する。1 回の接続で JSON の要求を 1 行読み、`orchestration.Service` を呼び、JSON の応答を 1 行書く。呼び出し元は要求の `agent`(`WS_AGENT_ID`)で名乗り、役割はアプリが自分の記録から引く(`WS_ROLE` を信じない)。エラーは理由を見せるために `err.Error()` をそのまま返す(`ws_msg` の `session.ErrQueued` だけは受け付けたと答え、送り直さないよう `Note` で伝える。宛先がターミナルで操作中の `session.ErrQueuedInTerminal` は、アプリに戻ったときに届くと伝える)。`app` と `infra` は `wsapi` を import しない(`app` は `wsproto` も import しない)。
- `wsproto` は標準ライブラリだけを import する(`wsapi` と `tsumugi mcp` の両方から使うため)。
- `hook` は PreToolUse フックとして Claude Code から呼ばれる別の入口。stdin の JSON を `guard.Request` にして `guard.Decide` を呼び、拒否のときだけ stdout に書く。まだブランチが無いかは、アプリにも git にも聞かず、worktree の `HEAD` のファイルを読んで見る(アプリを閉じたままターミナルで続けているときも働くように。読めないときは止めない)。判定そのものは `domain/guard` に置く。`main.go` は引数が `hook` なら Wails の初期化より前に `hook.Run` へ振り分ける。
- `mcp` は MCP サーバー ws の、もう 1 つの別の入口。同梱プラグインの `.mcp.json` から `<実行ファイルの絶対パス> mcp` の形で、シェルを通さず起動される(パスは `plugin.Install` が書き出すときに埋め込む。`hooks.json` の `hook` も同じ)。`wsproto`・`github.com/modelcontextprotocol/go-sdk`・標準ライブラリだけを import する。stdin / stdout で MCP を話し、道具(`ws_msg` / `ws_ls`、`WS_ROLE=orchestrator` のときだけ `ws_spawn`、`WS_ROLE=agent` のときだけ `ws_branch`)の呼び出しを `WS_SOCKET` に `wsproto.Call` で中継する(`WS_AGENT_ID` で名乗る)。判定はアプリ(`wsapi` の先)に任せ、`OK false` は理由を載せたツールのエラー(`isError: true`)にする。stdout は MCP の通信路なので、ログは標準エラーにだけ出す。`main.go` は引数が `mcp` なら Wails の初期化より前に `mcp.Run` へ振り分ける。
- 依存方向は `.golangci.yml` の depguard で検査する。層を足す・変えるときは depguard の設定も合わせて直す。

### Service(`app/<ctx>/service.go`)と Manager(`app/session/manager.go`)

- Service は薄い orchestration に留める。Repository で集約を読む → 集約のメソッドを呼ぶ → 保存する → イベントを発行する。
- エージェントのプロセスは `session.Manager` が持つ(起動・停止・許可確認の待ち・状態の更新)。状態の遷移の規則は `agent.Status.Next`(domain)に置き、Manager はそれを呼ぶだけにする。
- 判定・計算・状態遷移は集約と値オブジェクトに置く(`go-domain.md`)。Service / Manager に `if` でビジネス判定を書かない。
- 公開メソッドの引数・戻り値は値オブジェクトと集約で表す(例外は `go-domain.md`)。区分の判定は区分の型の述語メソッドで書き、Service / desktop / infra で区分の定数と `==` 比較しない。
- I/O を伴う app の Service / Manager / Repository のメソッドは第 1 引数で `ctx context.Context` を受ける。例外は、起動済みのプロセスを操作する `session.Process` のメソッドと、`Manager.Status` / `Manager.StopAll`(手元のプロセスの状態を見る、全部を止める)。

### トランザクションは置かない

- トランザクションの仕組み(`TxRunner` のようなもの)は置かない。アプリは 1 プロセスで、`infra/filestore` の `Store` が mutex で読み書きを直列にする。`state.json` は一時ファイルに書いてから rename で置き換える。
- 同じエージェントへの操作は `session.Manager` がエージェントごとの mutex で直列にする。

### イベント発行

- `app.Publisher` の `Publish` は **保存が成功した後にだけ** 呼ぶ。保存に失敗したら発行しない。
- イベントの型は `app/events.go`(`AgentEventAppended` / `AgentStatusChanged`)。実装は `desktop.Publisher` で、Wails のイベント `agent:event` / `agent:status` として画面に送る(`desktop-api.md`)。新しい種類を足すときは、Wails のイベント名と画面の無効化(`web-architecture.md`)も合わせて足す。

### Repository と外部境界

- interface は使う側の `app/<ctx>/` に置き、実装を `infra/*` に置く。

| interface(app) | 実装 |
|---|---|
| `workspace.Repository` / `task.Repository` / `settings.Repository` / `session.TimelineRepository` | `infra/filestore`(`Store.Workspaces()` / `Tasks()` / `Settings()` / `Timeline()`) |
| `session.CommandStore`(最後に取れたコマンドの一覧) | `infra/filestore`(`Store.Commands()`。`commands.json`) |
| `task.WorkspaceFinder` / `session.AgentStore` / `task.TimelineDeleter` / `task.OutboxDeleter` | `infra/filestore`(同じ Repository を渡す) |
| `task.Git` | `infra/git`(`git.Git`。git。デフォルトブランチの問い合わせにだけ gh も使う) |
| `workspace.RepoScanner` | `infra/reposcan`(`reposcan.Scanner`) |
| `workspace.SettingsReader` | `infra/filestore`(`Store.Settings()`。`settings.Repository` と同じもの) |
| `workspace.Dirs` / `task.Dirs` / `settings.Dirs` | `infra/workspacedir`(`workspacedir.Dirs`。置き場所は固定せず、引数で受ける) |
| `session.Adapter` / `session.Process` | `infra/claude`(`claude.Adapter`。`claude -p` の stream-json) |
| `session.Terminal` | `infra/terminal`(`terminal.CommandTerminal`) |
| `task.Stopper` / `task.StatusReader` | `app/session`(`session.Manager`) |
| `orchestration.Tasks` | `infra/filestore`(`Store.Tasks()`) |
| `orchestration.Timeline`(昇格の引き継ぎの要約に、エージェントの記録を読む) | `infra/filestore`(`Store.Timeline()`。`session.TimelineRepository` と同じもの) |
| `orchestration.Spawner` | `app/task`(`task.Service`) |
| `orchestration.Sessions` | `app/session`(`session.Manager`) |
| `outcome.Tasks` | `infra/filestore`(`Store.Tasks()`) |
| `outcome.Git` | `infra/git`(`git.Git`。差分の量、コミットの件名、push) |
| `outcome.GitHub` | `infra/github`(`github.GitHub`。本体の origin から GitHub のリポジトリかを決め、gh で PR と CI を調べ、PR を作る) |
| `wsapi.Handler` | `app/orchestration`(`orchestration.Service`) |
| `attention.Notifier` / `attention.Badge` | `desktop`(`desktop.Notifier` / `desktop.DockBadge`。Wails の通知と Dock のサービスを使う) |
| `attention.Tasks` | `infra/filestore`(`Store.Tasks()`) |
| `app.Publisher` | `desktop.Publisher` と `app/attention`(`attention.Watcher`)。`main.go` が `app.Publishers` で並べて `session.Manager` に渡す |

- 同梱プラグインの設置(`plugin.Install`)、ログインシェルの環境変数の取り込み(`shellenv.Import`)、CLI の版の確認(`claude.CheckVersion`)、使えるコマンドの一覧の取得(`Adapter.ProbeCommands`。取れた一覧は `Store.Commands()` に最後の一覧として残す)は起動時に `main.go` が直接呼ぶ。interface は置かない。エージェントを起動できる最低の版(2.1.295)は、起動時の警告とは別に、`session.Adapter.Prepare` が起動のたびに確かめる。
- `session.Manager` は、アプリで起動する前と「ターミナルで開く」の前に `session.Adapter.Prepare` を呼ぶ。`Prepare` は OS ごとの指定(Windows では Git Bash の場所と PowerShell の道具の禁止)を足し、`GuardProbe` があれば(エージェントなら)claude の版と、フックが worktree の外への Write を拒否することを確かめる。だめなら `domain.ErrConflict`。
- `ghq root`(`ghq.Ghq.Root`。初回の設定画面の候補と、前の版の `state.json` の移行に使うだけで、失敗しても続ける)も `main.go` が直接呼ぶ。`desktop` が置き場所を調べる `reposcan.Scanner.Count` は、`main.go` が関数(`desktop.Deps.CountRepos`)で渡す。
- ログは `slog` の既定の出力に書く。`main.go` が起動の最初に、標準エラーとログのファイル(`config.LogDir` の `tsumugi.log`。macOS は `~/Library/Logs/tsumugi/`、Windows は `%LOCALAPPDATA%\tsumugi\logs\`。`logfile.Open`)の両方へ出るようにする。`hook` と `mcp` は別のプロセスで、このファイルには書かない。
- JSON の形(非公開の `xxxRow`)は `infra/filestore` に閉じ込め、読むときに `NewXxx` / `ParseXxx` で検証してドメインの型に戻す。`app` / `desktop` に `xxxRow` を出さない。
- ディレクトリの操作(存在確認・削除)は `app` で `os` を直接呼ばず、`Dirs` を通す。
- 実装が interface を満たすことは `var _ task.Repository = (*TaskRepository)(nil)` の形で確かめる(`infra/filestore` は実装の隣、それ以外は `main.go` にまとめる)。
- 不在は `domain.ErrNotFound` に包み直して返す(`error-handling.md`)。

### 外に触れるときの約束

- `~/.claude/` 以下には書き込まない。同梱プラグインは `--plugin-dir` で、アプリが起動したセッションにだけ渡す。エージェントに `--permission-mode` を渡さない。
- アプリの状態は `config.AppSupportDir`(macOS は `~/Library/Application Support/tsumugi/`、Windows は `%AppData%\tsumugi\`)に置く。ws のソケット(`ws.sock`。Windows も AF_UNIX)も同じ場所。リポの中にアプリ用のファイルを書かない。
- リポジトリの本体の checkout は編集しない。読み取り(origin の URL、デフォルトブランチ、ブランチの一覧など)のほかに使うのは `git -C <本体> fetch`、`worktree add` / `worktree remove`、`branch -D` と、タスクを閉じるときに worktree のディレクトリがすでに無い場合だけの `worktree prune`(`.git/worktrees` の登録だけを消し、本体のファイルとブランチには触れない。同じリポの、ほかの消えた worktree の登録も一緒に消える)。
- エージェントの worktree からは、差分と件名の読み取りのほかに、`ws_branch` が呼ばれたときの `switch -c <ブランチ>`(未コミットの変更は残る。保存に失敗したら、コミットとファイルを動かさずに取り消す)と、`ws_spawn` でエージェントに渡すときの `switch -c <ブランチ>`(使い回したチェックアウトで保存に失敗したら、`switch --detach origin/<base>` で元の形に戻す)と、「PR を作る」が押されたときだけ `push --no-follow-tags -u origin <ブランチ>` を流す(ブランチだけを送り、force しない)。worktree は本体と `.git/config` を共有するので、本体の `.git/config` にブランチの追跡先が書かれる。未コミットの変更は `git --no-optional-locks status` で調べる(くり返し調べるので、ロックを取るとエージェントの `git add` や `git commit` が失敗する)。
- GitHub に書き込むのは、「PR を作る」が押されたときの push と `gh pr create` だけ。ほかの gh の呼び出し(`gh repo view` / `gh pr list` / `gh auth status`)は読み取るだけ。

### DI

- 配線は直下の `main.go` の手書きコンストラクタ注入だけで行う(`NewService(...)` / `NewManager(Deps{...})` に Repository・infra の実装・Publisher を渡す)。DI コンテナやグローバル変数は使わない。
- 現在時刻(`session.Deps.Now`)と ID の採番(`task.Deps.NewTaskID` / `NewAgentID`)は関数で注入し、テストで固定できるようにする。

## Why

- 関心の分離: ビジネスロジックは domain、手順は app、I/O は infra、画面との境界の都合は desktop に置くと、どこを読めば何が分かるかが一定になる。
- 逆向きの依存を許すと、テストで差し替えられなくなり、層の独立性が崩れる。interface を使う側(app)に置くのはそのため。
- Service にロジックを書くと、ロジックが Service と domain に二重化し、domain がデータの写しになる。
- 保存の前に発行すると、画面がイベントを受けて取り直したときに、まだ無い(あるいは保存に失敗した)記録を探すことになる。
- 書き手が 1 プロセスだけなので、mutex で直列にし rename で置き換えれば、トランザクションの仕組みを持たなくても途中の状態は残らない。

## How to apply

✅ プロセスから届いたイベントの扱い(`app/session/manager.go`)

```go
// 保存してから発行する
if err := m.timeline.Append(ctx, id, ev); err != nil {
    return err
}
m.pub.Publish(app.AgentEventAppended{Agent: id, Event: ev})
// 遷移の規則は domain の Status.Next に任せる(pending は、返事待ちの確認がまだ残っているか)
if next := cur.Next(ev.Kind, pending); next != cur {
    m.pub.Publish(app.AgentStatusChanged{Agent: id, Status: next})
}
```

❌ `Append` の前に `Publish` する / Manager で `if st == agent.StatusWaiting` のように判定する / `app` から `infra/filestore` を import する / `desktop` から `infra/git` を直接呼ぶ。

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.2〜6.6 節
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) 「ビルダーに任された点の決定」「ファイル構成」
- rule: [go-domain](go-domain.md) / [error-handling](error-handling.md) / [desktop-api](desktop-api.md)
