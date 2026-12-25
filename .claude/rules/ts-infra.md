---
paths: ["backend/src/infra/**/*.ts", "backend/src/app/**/*.ts"]
---

# TS Infra

バックエンドの層と依存の向き、Repository と外部境界の置き場所、外に触れるときの約束、配線(DI)と、`backend/src/infra` の書き方。エラーの包み方は [error-handling](error-handling.md)、名前・文字列・値オブジェクトの扱いは [ts-domain](ts-domain.md) に従う。

## Rule

### 層と依存方向

```
main(入口。窓、RPC の受け手、画面向けの型とエラーの変換、画面へのメッセージ、通知と Dock、配線)
  │
  ▼
app(ユースケース = Service / session.Manager、Repository / 外部境界の interface、Event / Publisher)
  ▲
  │
infra(filestore = state.json と events/*.jsonl と commands.json と溜め置き、git = git(デフォルトブランチの問い合わせにだけ gh も使う)、github = origin の判定と gh の PR、ghq = `ghq root` を調べるだけ、reposcan = 置き場所の下のリポジトリを探す、workspacedir、agent/claude = Claude のアダプター(Agent SDK)、agent/guard = ガードのフック、plugin = 同梱プラグイン、shellenv = ログインシェルの環境変数、config = OS ごとの場所、logfile = ログのファイル、proc = 外のコマンドの起動)

domain(集約・値オブジェクト・ドメインエラー・フックの判定 guard)← どの層からも参照してよい
rpc(画面との契約の型)← main と frontend が参照する
```

- 依存は `main → app ← infra`。`domain` はどこにも依存しない([ts-domain](ts-domain.md) の「依存の境界」)。横の依存と逆向きの依存は禁止。
- `app` が import してよいのは `app` と `domain` だけ(`import type` も含む。`node:` と npm も使わない)。app のサービスの書き方は [ts-app](ts-app.md) に置く。
- `infra` が import してよいのは `infra`・`domain`・`node:` のモジュール・npm のパッケージと、`app` の型だけ。`app` は文の全体が型だけの `import type` / `export type` で指す(`import { type X }` は値の import とみなす)。`bun:` は使わない。
- `main/` を import してよいのは `main/` だけ。実装を名指しして配線するのは `main/`。`main/` の書き方は [ts-main](ts-main.md) に置く。
- `rpc/` は `rpc/` の外を何も import しない。frontend が backend を指すのは `rpc/` の型(`import type` / `export type`)だけ([rpc-api](rpc-api.md))。
- `electrobun`(と `electrobun/*`)を使うのは `main/` だけ。infra・app・domain では使わない。
- Agent SDK(`@anthropic-ai/claude-agent-sdk` と `@anthropic-ai/claude-agent-sdk/*`)と `zod`(と `zod/*`)を import してよいのは `infra/agent/claude/` の中だけ(型だけの import も)。app と domain は SDK の型を知らず、`app/session/cli.ts` の境界の型だけを使う。
- `node:child_process`(と `child_process`)を import してよいのは `infra/proc/proc.ts` だけ。app と infra の本体で Bun のプロセスの起動(`Bun.spawn`・`Bun.spawnSync`・`Bun.$`)を使わず、infra で `"bun"` を import しない。
- `backend/src/layers.test.ts` がこれを確かめる(層を足す・変えるときは検査も直し、同じファイルの見本のテストで拾うべきものを全部拾うことを確かめる)。import を読み取る `specifiers()` は `backend/src/specifiers.test.ts` にあり、`domain/boundary.test.ts` と共有する(テストのファイルからテストの入ったファイルを import すると、bun がそのテストを import した側でも流すことがあるので、補助はテストを持たない `.test.ts` に置く)。

### 配置と OS の分け方

- infra のコードは `backend/src/infra/<pkg>/<file>.ts`。テストは隣の `<file>.test.ts`。窓口のファイルと import の書き方は [ts-domain](ts-domain.md) の「配置」と同じ。
- OS(macOS と Windows)によって変わる部分(パス、プロセスの起動と停止、ログインシェル)は infra の内側にまとめ、1 つのファイルの中で `process.platform === "win32"` で分ける。外に見える関数と型は OS で変えない。`process.platform` で分けるのは infra の中だけ(main・app・domain では分けない)。ガードのパスの書き方は、OS ではなく worktree のパスの形で `domain/guard` が選ぶ。
- OS を絞るテストは `test.skipIf(process.platform !== "win32")` / `test.skipIf(process.platform === "win32")` で絞る。CI は macOS と Windows の両方で流れる。

### Repository と外部境界

- interface は使う側の `app/<ctx>/` に置き、実装を `infra/*` に置く。実装のクラスには `implements apptask.Git` のように付けて型で確かめる(`export const _check: ... = new Impl(...)` は書かない)。

| interface(app) | 実装 |
|---|---|
| `workspace.Repository` / `task.Repository` / `settings.Repository` / `session.TimelineRepository` | `infra/filestore`(`Store` の `workspaces()` / `tasks()` / `settings()` / `timeline()`) |
| `session.CommandStore`(最後に取れたコマンドの一覧) / `session.Outbox`(溜め置き) | `infra/filestore`(`Store` の `commands()` / `outbox()`) |
| `task.WorkspaceFinder` / `session.AgentStore` / `task.TimelineDeleter` / `task.OutboxDeleter` / `workspace.TaskLister` / `workspace.SettingsReader` | `infra/filestore`(同じ Repository を渡す) |
| `task.Git` | `infra/git`(`Git`。git。デフォルトブランチの問い合わせにだけ gh も使う) |
| `workspace.RepoScanner` | `infra/reposcan`(`Scanner`) |
| `workspace.Dirs` / `task.Dirs` / `settings.Dirs` | `infra/workspacedir`(`Dirs`。置き場所は固定せず、引数で受ける) |
| `session.Adapter` / `session.Process` | `infra/agent/claude`(`ClaudeAdapter`。Agent SDK の `query()`) |
| `task.Stopper` | `app/session`(`session.Manager`) |
| `orchestration.Tasks` / `orchestration.Timeline` / `outcome.Tasks` / `attention.Tasks` | `infra/filestore`(`Store` の `tasks()` / `timeline()`) |
| `orchestration.Spawner` | `app/task`(`task.Service`) |
| `orchestration.Sessions` | `app/session`(`session.Manager`) |
| `orchestration.WsHandlers`(`ws_*` の道具の処理) | `app/orchestration`(`orchestration.Service`。`main/spec.ts` が道具に渡す) |
| `outcome.Git` | `infra/git`(`Git`。差分の量、コミットの件名、push) |
| `outcome.GitHub` | `infra/github`(`GitHub`。本体の origin から GitHub のリポジトリかを決め、gh で PR と CI を調べ、PR を作る) |
| `attention.Notifier` / `attention.Badge` | `main/notifier.ts`(`Notifier` / `DockBadge`。Electrobun の通知と Dock) |
| `app.Publisher` | `main/publisher.ts` の `Publisher` と `app/attention`(`Watcher`)。`main/compose.ts` が `Publishers` で並べて `session.Manager` に渡す |

- 同梱プラグインの設置(`plugin.install`)、ログインシェルの環境変数の取り込み(`shellenv.importEnv`)、CLI の版の確認(`checkVersion`)、使えるコマンドの一覧の取り直し(取れた一覧は `Store` の `commands()` に最後の一覧として残す)、`ghq root`(初回の設定画面の候補にだけ使い、失敗しても続ける)は、起動時に `main/compose.ts` が直接呼ぶ。interface は置かない。エージェントを起動できる最低の版(2.1.295)は、起動時の警告とは別に、`session.Adapter` の `prepare` が起動のたびに確かめる。
- `session.Manager` は、アプリで起動する前に `Adapter.prepare` を呼ぶ。`prepare` は OS ごとの指定(Windows では Git Bash の場所と PowerShell の道具の禁止)を足し、エージェント(ガードの範囲が有る)なら worktree を動かす道具を禁じて、claude の版を確かめる。だめなら `ConflictError`。
- JSON の形(非公開の `xxxRow`)は `infra/filestore` に閉じ込め、読むときに `newXxx` / `parseXxx` で検証してドメインの型に戻す。`app` / `main` に `xxxRow` を出さない。
- ディレクトリの操作(存在確認・削除)は app で直接行わず(app は `node:` を使えない)、`Dirs` を通す。
- 不在は `NotFoundError` で投げる([error-handling](error-handling.md))。

### 外に触れるときの約束

- `~/.claude/` 以下には書き込まない。同梱プラグインは Agent SDK の `plugins` オプションで、アプリが起動したセッションにだけ渡す(`infra/agent/claude/options.ts`)。エージェントには許可モードを渡さない(`StartOptions.permissionMode` は空。オーケストレーターだけ `default`)。
- アプリの状態は `infra/config` の `appSupportDir()`(macOS は `~/Library/Application Support/dev.kukv.tsumugi/`、Windows は `%AppData%\dev.kukv.tsumugi\`)に置く。リポの中にアプリ用のファイルを書かない。
- リポジトリの本体の checkout は編集しない。読み取り(origin の URL、デフォルトブランチ、ブランチの一覧など)のほかに使うのは `git -C <本体> fetch`、`worktree add` / `worktree remove`、`branch -D` と、タスクを閉じるときに worktree のディレクトリがすでに無い場合だけの `worktree prune`(`.git/worktrees` の登録だけを消し、本体のファイルとブランチには触れない。同じリポの、ほかの消えた worktree の登録も一緒に消える)。
- エージェントの worktree からは、差分と件名の読み取りのほかに、`ws_branch` が呼ばれたときの `switch -c <ブランチ>`(未コミットの変更は残る。保存に失敗したら、コミットとファイルを動かさずに取り消す)と、`ws_spawn` でエージェントに渡すときの `switch -c <ブランチ>`(使い回したチェックアウトで保存に失敗したら、`switch --detach origin/<base>` で元の形に戻す)と、「PR を作る」が押されたときだけ `push --no-follow-tags -u origin <ブランチ>` を流す(ブランチだけを送り、force しない)。worktree は本体と `.git/config` を共有するので、本体の `.git/config` にブランチの追跡先が書かれる。未コミットの変更は `git --no-optional-locks status` で調べる(くり返し調べるので、ロックを取るとエージェントの `git add` や `git commit` が失敗する)。
- GitHub に書き込むのは、「PR を作る」が押されたときの push と `gh pr create` だけ。ほかの gh の呼び出し(`gh repo view` / `gh pr list` / `gh auth status`)は読み取るだけ。

### 配線(DI)

- 配線は `main/compose.ts` の `compose` の手書きのコンストラクタ注入だけで行う(`new Service({ ... })` / `new Manager({ ... })` に Repository・infra の実装・Publisher を渡す)。DI コンテナやモジュールのトップレベルの共有の状態は使わない。
- 現在時刻(`now`)と ID の採番(`newTaskID` / `newAgentID`)は関数で注入し、テストで固定できるようにする([ts-app](ts-app.md) の「サービスと `Deps`」)。

### 非同期と `signal`

- I/O を伴うメソッドは `Promise` を返し、最後の引数に `signal?: AbortSignal` を取る。受けた `signal` は、流すコマンドの `run` まで渡す。
- 時間の上限は `infra/proc/proc.ts` の `withTimeout(signal, ms)`(`AbortSignal.any([signal, AbortSignal.timeout(ms)])`)で付ける。取り消しと時間切れを分けるところは、合わせた signal の `reason` を `proc` の `errorName` に渡し、`"TimeoutError"` かで見る。
- `run` を呼ぶ側で共有する補助(`withTimeout`・`exit status N` の文を組む `exitStatus`・エラーの文を取り出す `message`・`errorName`)は `proc` に置く。各パッケージで同じものを書かない。
- 呼ぶ側(app)との取り決め:
  - 取り消し(時間切れでないもの)は、包まずに `signal.reason` で投げる。
  - 例外: `git` の push は取り消しも時間切れも `ConflictError` に包み、`cause` に `reason` を持つ。`gh` の時間切れは「タイムアウト」を理由にした `ConflictError`。ログインシェル(shellenv)の時間切れは `timed out after Ns` の素の `Error`。
  - 内側で付けた上限の時間切れ(`git.fetch` の 60 秒など)は、包まずに `name` が `"TimeoutError"` の `reason` のまま出る。app は取り消しをエラーの `name` ではなく、自分が渡した外の `signal?.aborted` で見分ける。
- `signal` を取るメソッドで fs に触れるところは `node:fs/promises` を使い、同期の `xxxSync` で木を歩かない(イベントループを止めないため。reposcan と workspacedir。Windows の `run` が PATH の項目を `statSync` で調べるのは除く)。filestore は `signal` を使わない(引数は `_signal`)。読み書きは `node:fs/promises` で、同期の fs を使うのは `signal` を取らない `open`(起動時に一度だけ `state.json` を読む)だけ。
- 取り消しを伝えたくない呼び出しは、`signal` を渡さない。
- 起動時に一度だけ呼ぶ `signal` を取らない関数(`config.appSupportDir`、`logfile.open` など)は同期のままにする(`node:fs` の `xxxSync` を使う)。

### 外のコマンドは `run` だけ

- `git`・`gh`・`ghq`・ログインシェルは `infra/proc/proc.ts` の `run(cmd, args, { cwd, env, stdin, signal })` だけで流す。`node:child_process` と `Bun.spawn` をほかで直に使わない。シェルを通さない(`run` は `spawn(cmd, args, { shell: false })`)。
- `env` はこのプロセスの環境変数に重ねる(Windows では名前の大文字と小文字を区別せずに上書きする)。
- `run` は終了コードが 0 でなくても投げずに `{ code, stdout, stderr }` を返す(シグナルで止まったときの `code` は -1)。`exit status N` を文に入れるところは、呼ぶ側が `code` から組む。起動できなかったときは `exec: "<cmd>": <理由>` の `Error`(元のエラーは `cause`)を投げる。
- 取り消されると子を `SIGKILL` で止め(Windows は TerminateProcess)、子が終わってから `signal.reason` を投げる。止めるのは起動した子だけ(プロセスグループを止めるのは claude の起動)。
- claude は `proc.ts` の `spawnGroup(cmd, args, { cwd, env, signal })` で起動する(`run` と `node:child_process` は使わない)。返す `GroupProcess` は Agent SDK の `SpawnedProcess` を満たす形で、`infra/agent/claude/process.ts` が stdout を差し替えて(`withStdout`)から `spawnClaudeCodeProcess` で返す。`env` は `run` と違い環境変数の全部(SDK の `SpawnOptions.env` をそのまま渡す)。
  - POSIX は `detached` で起動して新しいプロセスグループの長にし、`kill(sig)` はグループ全体へ送る。claude が終わったあとは、残った子孫に SIGTERM → 1 秒 → SIGKILL を送り、それから `exit` を知らせる。
  - Windows は Job Object を使わず、`kill` で `run("taskkill", ["/T", "/F", "/PID", pid])` を流して木ごと止める(`bun:ffi` を infra に入れないため。アプリが落ちたときと、claude が先に終わったときは孫が残りうる)。起動できるのは PATH の上の `claude.exe` だけ(`.cmd` は起動しない)。
  - `killSync()` は `kill` と同じく子孫ごと止めるが、Windows でも `spawnSync` で taskkill を流し終えてから戻る(片づけが上限に当たったあとはすぐ終えるので、非同期の taskkill は流れ切らない)。POSIX はグループに SIGKILL を送る。
  - `exit` のあと、子孫が出力を持ったままなら `waitDelay`(2 秒)で親の側のパイプを閉じる。取り消し(`signal`)はグループへの SIGTERM。
- ガード(`infra/agent/claude/hook.ts` の PreToolUse フック)の matcher は `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent`。スキルの `!` のシェル(`PreSkillShellCommand`)にも、matcher を付けずに同じ `checkTool` を掛ける(道具の名前は `tool_name`、コマンドは `tool_input.command`。`tool_name` が `Bash` か `PowerShell` でなければ拒否する)。フックは確かめられなければ拒否する(fail closed。`onFailure: "block"`)。エージェントには `EnterWorktree` と `ExitWorktree` を `disallowedTools` で禁じ、`Agent` の `isolation: "worktree"` はガードが拒否する。
- SDK は `allowedTools` / `disallowedTools` を `,` でつないで CLI に渡すので、道具の名前と型(`mcp__tsumugi__*` など)に `,` を入れない。
- PATH を歩く `lookPath(cmd, env?)` は `proc.ts` から全 OS で公開する(claude の場所を探すのに使う)。POSIX は PATH の上の、ディレクトリでなく実行の権限が付いたファイルを探し、作業ディレクトリ・空の項目・相対の項目は見ない。見つからなければ `exec: "<cmd>": executable file not found in $PATH`。Windows は下の決まりのまま。
- 子が終わっても孫(ssh など)が出力を持ったままのときは、2 秒で待つのをやめ、親の側のパイプを閉じて、それまでに読めた分を結果にする(成功として扱う。孫はそのあと書けば EPIPE で終わる)。決着したあと(取り消しのときも)はパイプを閉じ、出力を溜めない。
- 子が終わったあと、この 2 秒を待っているあいだに取り消されたときは、出力が閉じるのと 2 秒が過ぎるのと、どちらが先かで決まる。出力が先に閉じれば `signal.reason` で投げ、2 秒が先なら結果を返す(resolve しうる)。
- Windows で起動できるのは PATH の上の `.exe` だけ。`.cmd` / `.bat` は起動しない(claude も `claude.exe` だけで、`claude.cmd` には対応しない)。作業ディレクトリは探さない(利用者のリポの中の `gh.exe` などを起動しないため)。`run` が自分で PATH(`env` で渡したものがあればそれ)を歩いて絶対パスにしてから起動し、PATH の相対のディレクトリは見ない。`cmd` に区切り(`\` `/` `:`)があれば探さずにそのまま使う。調べられない項目(ファイルを指す、権限が無いなど、`stat` が投げるもの)は飛ばして次を見る。見つからなければ `exec: "<cmd>": executable file not found in %PATH%` を投げる。macOS の `run` は `spawn` の探し方のまま。
- 標準出力と標準エラーは UTF-8 として読む。
- テストで外のコマンドを差し替えるところ(`gh`)は、実行の関数をコンストラクタで受ける。git は一時ディレクトリに本物のリポを作って確かめる。

### エラーの包み方

- domain のエラー(`ValidationError` / `NotFoundError` / `ConflictError`)に包む場所と文は [error-handling](error-handling.md) の infra の項に従う。
- domain のエラーでないものに前置きを付けるときは、素の `Error` に `message` を `前置き: ${元の message}`、元のエラーを `{ cause }` で持つ。
- 壊れた保存データのエラーは、`NotFoundError` と取り違えない形(素の `Error` に `cause` で持つ)にする。`instanceof NotFoundError` で一致させない。

### ログ

- ログは `console.warn` / `console.error` に書き、2 つめの引数にオブジェクトでキーを添える(`{ dir, err }` など。reposcan は `error`。エラーの値は `message(e)` の文)。`console` をログのファイルへ流すのは `main/log.ts`([ts-main](ts-main.md))。

### 文字列

- 空白の除去・小文字化・大文字と小文字を区別しない比較・並べ替えは `domain/strings.ts` を使う([ts-domain](ts-domain.md) の「文字数」)。JS の `trim()` / `toLowerCase()` / `sort()` の既定の比較を使わない(ASCII だけと決まっているところを除く)。
- エラーの文の中の引用は `domain/errors.ts` の `quote`。

### 保存の形式と原子的な書き込み

- 保存するファイルは JSON(`state.json`、`commands.json`、`events/*.jsonl`、溜め置き)で、行の形は `infra/filestore` の `xxxRow` の `type` にする。`xxxRow` は `infra/filestore` の外に出さない。読むときは domain の `newXxx` / `parseXxx` で検証して戻す。
- 前の版からの移行は持たない。
- トランザクションの仕組み(`TxRunner` のようなもの)は置かない。アプリは 1 プロセスで、`infra/filestore` の `Store` が読み書きを 1 本の Promise の列で直列にする。書き込みは一時ファイルに書いてから rename で置き換える(途中で落ちても前の中身が残る。rename に失敗したら一時ファイルを消す)。
- 置き場所は `infra/config` の `appSupportDir()` / `logDir()`(ディレクトリの名前は `dev.kukv.tsumugi`)。Electrobun の API は infra で呼ばない。

### テスト

- テストの形は [ts-domain](ts-domain.md) の「テスト」と同じ。
- 一時ディレクトリは `mkdtempSync(path.join(tmpdir(), "tsumugi-<pkg>-"))` で作り、`afterEach` か `finally` で消す。環境変数を変えるテストは、最初に変える前の値を覚えて `afterEach` で戻す(無かったものは `delete` する)。
- 環境や OS によってテストを飛ばすときは、ファイルを読み込むときに試して(シンボリックリンクを作れるか、読めないディレクトリを作れるかなど)、`test.skipIf(...)` で飛ばす。テストの中で `return` して抜けない(通ったように見えるため)。試しに作ったものは、作るのに失敗したときも投げずに消す。
- 外のコマンドを使うテストで、Mac でも Windows でも流したいものは、`process.execPath`(テストを流している bun)に `-e` で JS を渡す。`sh` と `cmd.exe` を使わない。

## Why

- 関心の分離: ビジネスロジックは domain、手順は app、I/O は infra、画面との境界の都合は main に置くと、どこを読めば何が分かるかが一定になる。
- 逆向きの依存を許すと、テストで差し替えられなくなり、層の独立性が崩れる。interface を使う側(app)に置くのはそのため。app が infra や node に依存すると、テストで差し替えられなくなる。infra が app の値に依存すると、層の向きが崩れる。
- コマンドの起動を `run` 1 か所に集めると、シェルを通さないこと、取り消しが子に伝わること、Windows の環境変数と `.exe` の探し方が、すべての呼び出しで同じになる。パスに空白・日本語・`'` があっても壊れない。
- 取り消しで子を止めずに Promise だけを終わらせると、git や gh が裏で動き続け、リポのロックを持ったまま残る。
- 書き手が 1 プロセスだけなので、読み書きを直列にし rename で置き換えれば、トランザクションの仕組みを持たなくても途中の状態は残らない。

## How to apply

✅ `const { code, stdout, stderr } = await run("git", ["-C", repoDir.toString(), "fetch", "origin"], { signal })` / `class Git implements apptask.Git` / `import type * as apptask from "../../app/task/git"` / `test.skipIf(process.platform !== "win32")("...", ...)`
❌ `spawn("git ...", { shell: true })` / `execSync(...)` / `Bun.spawn(...)` を infra の各所で呼ぶ / app で `process.platform` を見る / app から `infra/filestore` を import する / main から `infra/git` を直接呼んでサービスを飛ばす / infra から `import { Service } from "../../app/task/service"` / 壊れた行のエラーを `NotFoundError` で投げる

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.2〜6.6 節 / [docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md](../../docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md) 5.1 節・5.3 節
- rule: [ts-domain](ts-domain.md) / [ts-app](ts-app.md) / [ts-main](ts-main.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md)
