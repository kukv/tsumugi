---
paths: ["backend/src/infra/**/*.ts", "backend/src/app/**/*.ts"]
---

# TS Infra

`backend/src/infra` は Go の `internal/infra` と `internal/config` を、`backend/src/app` は Go の `internal/app` の境界の型を TS に移したもの。層と依存の向き、Repository と外部境界の置き場所、外に触れるときの約束は [go-architecture](go-architecture.md) と、エラーの包み方は [error-handling](error-handling.md) と同じ。ここには TS での書き方だけを置く。名前・文字列・値オブジェクトの扱いは [ts-domain](ts-domain.md) に従う。

## Rule

### 配置と OS の分け方

- Go の `internal/infra/<pkg>/<file>.go` → `backend/src/infra/<pkg>/<file>.ts`、`internal/config` → `backend/src/infra/config/`。テストは隣の `<file>.test.ts`。窓口のファイルと import の書き方は [ts-domain](ts-domain.md) の「配置」と同じ。
- OS ごとの `xxx_unix.go` / `xxx_windows.go` は 1 つのファイルにまとめ、`process.platform === "win32"` で分ける(Go の `!windows` は `win32` 以外の全部)。外に見える関数と型は OS で変えない。`process.platform` で分けるのは infra の中だけ(app と domain では分けない)。
- `_unix_test.go` / `_windows_test.go` のテストは `test.skipIf(process.platform !== "win32")` / `test.skipIf(process.platform === "win32")` で OS を絞る。CI は macOS と Windows の両方で流れる。
- 段階 4 で移したもの: `internal/infra/claude` は `backend/src/infra/agent/claude/`、ガード(Go の `internal/hook`)は `backend/src/infra/agent/guard.ts`、`internal/infra/plugin` は `backend/src/infra/plugin/`。
- 移さないもの: `internal/infra/macwindow`、`internal/infra/filestore/migrate.go`。

### 層

- `app` が import してよいのは `app` と `domain` だけ(`import type` も含む。`node:` と npm も使わない)。app のサービスの書き方は [ts-app](ts-app.md) に置く。
- `infra` が import してよいのは `infra`・`domain`・`node:` のモジュール・npm のパッケージと、`app` の型だけ。`app` は文の全体が型だけの `import type` / `export type` で指す(`import { type X }` は値の import とみなす)。`bun:` は使わない。
- `main/` を import してよいのは `main/` だけ。実装を名指しして配線するのは `main/`(Go の `main.go`)。`main/` の書き方は [ts-main](ts-main.md) に置く。
- `electrobun`(と `electrobun/*`)を使うのは `main/` だけ。infra・app・domain では使わない。
- Agent SDK(`@anthropic-ai/claude-agent-sdk` と `@anthropic-ai/claude-agent-sdk/*`)と `zod`(と `zod/*`)を import してよいのは `infra/agent/claude/` の中だけ(型だけの import も)。app と domain は SDK の型を知らず、`app/session/cli.ts` の境界の型だけを使う。
- `node:child_process`(と `child_process`)を import してよいのは `infra/proc/proc.ts` だけ。app と infra の本体で Bun のプロセスの起動(`Bun.spawn`・`Bun.spawnSync`・`Bun.$`)を使わず、infra で `"bun"` を import しない。
- `backend/src/layers.test.ts` がこれを確かめる(検査を変えたら、同じファイルの見本のテストで拾うべきものを全部拾うことを確かめる)。import を読み取る `specifiers()` は `backend/src/specifiers.test.ts` にあり、`domain/boundary.test.ts` と共有する(テストのファイルからテストの入ったファイルを import すると、bun がそのテストを import した側でも流すことがあるので、補助はテストを持たない `.test.ts` に置く)。

### 境界の型と `implements`

- Go の `internal/app/<ctx>/` の interface は、`backend/src/app/<ctx>/<file>.ts` に TS の `interface` として写す(Go と同じファイル名)。サービスは段階 5 で同じファイルに足した([ts-app](ts-app.md))。
- 実装のクラスには `implements apptask.Git` のように付けて型で確かめる。Go の `var _ apptask.Git = (*Git)(nil)` に当たる `export const _check: ... = new Impl(...)` は書かない。

### 非同期と `signal`

- Go で `ctx context.Context` を取るメソッドは、TS では `Promise` を返し、最後の引数に `signal?: AbortSignal` を取る。受けた `signal` は、流すコマンドの `run` まで渡す。
- Go の `context.WithTimeout` は `AbortSignal.any([signal, AbortSignal.timeout(ms)])`。`infra/proc/proc.ts` の `withTimeout(signal, ms)` がこれを組むので、時間の上限はこれで付ける。取り消しと時間切れを分けるところ(Go の `errors.Is(ctx.Err(), context.DeadlineExceeded)`)は、合わせた signal の `reason` を `proc` の `errorName` に渡し、`"TimeoutError"` かで見る。
- `run` を呼ぶ側で共有する補助(`withTimeout`・Go の `exit status N` の文を組む `exitStatus`・Go の `err.Error()` に当たる `message`・`errorName`)は `proc` に置く。各パッケージで同じものを書かない。
- 呼ぶ側(app)との取り決め:
  - 取り消し(時間切れでないもの)は、包まずに `signal.reason` で投げる。
  - 例外は Go に合わせたものだけ。`git` の push は取り消しも時間切れも `ConflictError` に包み、`cause` に `reason` を持つ。`gh` の時間切れは「タイムアウト」を理由にした `ConflictError`。ログインシェル(shellenv)の時間切れは `timed out after Ns` の素の `Error`。
  - 内側で付けた上限の時間切れ(`git.fetch` の 60 秒など)は、包まずに `name` が `"TimeoutError"` の `reason` のまま出る。app は取り消しをエラーの `name` ではなく、自分が渡した外の `signal?.aborted` で見分ける。
- `ctx` を取るメソッドで fs に触れるところは `node:fs/promises` を使い、同期の `xxxSync` で木を歩かない(イベントループを止めないため。reposcan と workspacedir。Windows の `run` が PATH の項目を `statSync` で調べるのは除く)。filestore は Go と同じく `signal` を使わない(引数は `_signal`)。読み書きは `node:fs/promises` で、同期の fs を使うのは `ctx` を取らない `open`(起動時に一度だけ `state.json` を読む)だけ。
- Go の `context.WithoutCancel(ctx)` は、`signal` を渡さないことにする。
- `ctx` を取らない Go の関数(`config.AppSupportDir`、`logfile.Open` など)は同期のままにする(`node:fs` の `xxxSync` を使う)。

### 外のコマンドは `run` だけ

- `git`・`gh`・`ghq`・ログインシェルは `infra/proc/proc.ts` の `run(cmd, args, { cwd, env, stdin, signal })` だけで流す。`node:child_process` と `Bun.spawn` をほかで直に使わない。シェルを通さない(`run` は `spawn(cmd, args, { shell: false })`)。
- Go の `cmd.Dir` は `cwd`、`cmd.Env = append(os.Environ(), env...)` は `env`(このプロセスの環境変数に重ねる。Windows では名前の大文字と小文字を区別せずに上書きする)、`cmd.Stdin` は `stdin`。
- `run` は終了コードが 0 でなくても投げずに `{ code, stdout, stderr }` を返す(シグナルで止まったときの `code` は Go の `ExitCode()` と同じ -1)。Go の `exit status N` を文に入れるところは、呼ぶ側が `code` から組む。起動できなかったときは `exec: "<cmd>": <理由>` の `Error`(元のエラーは `cause`)を投げる。
- 取り消されると子を `SIGKILL` で止め(Windows は TerminateProcess)、子が終わってから `signal.reason` を投げる。止めるのは起動した子だけ(Go の git と gh の起動と同じ。プロセスグループを止めるのは段階 4 の claude の起動)。
- claude は `proc.ts` の `spawnGroup(cmd, args, { cwd, env, signal })` で起動する(`run` と `node:child_process` は使わない)。返す `GroupProcess` は Agent SDK の `SpawnedProcess` を満たす形で、`infra/agent/claude/process.ts` が stdout を差し替えて(`withStdout`)から `spawnClaudeCodeProcess` で返す。`env` は `run` と違い環境変数の全部(SDK の `SpawnOptions.env` をそのまま渡す)。
  - POSIX は `detached` で起動して新しいプロセスグループの長にし(Go の `Setpgid`)、`kill(sig)` はグループ全体へ送る。claude が終わったあとは、Go の `unixGroup.end` と同じく、残った子孫に SIGTERM → 1 秒 → SIGKILL を送り、それから `exit` を知らせる。
  - Windows は Job Object を使わず、`kill` で `run("taskkill", ["/T", "/F", "/PID", pid])` を流して木ごと止める(`bun:ffi` を infra に入れないため。アプリが落ちたときと、claude が先に終わったときは孫が残りうる)。起動できるのは PATH の上の `claude.exe` だけ(`.cmd` は起動しない)。
  - `killSync()` は `kill` と同じく子孫ごと止めるが、Windows でも `spawnSync` で taskkill を流し終えてから戻る(片づけが上限に当たったあとはすぐ終えるので、非同期の taskkill は流れ切らない)。POSIX はグループに SIGKILL を送る。
  - `exit` のあと、子孫が出力を持ったままなら `waitDelay`(2 秒)で親の側のパイプを閉じる。取り消し(`signal`)はグループへの SIGTERM。
- ガード(`infra/agent/claude/hook.ts` の PreToolUse フック)の matcher は `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent`。スキルの `!` のシェル(`PreSkillShellCommand`)にも、matcher を付けずに同じ `checkTool` を掛ける(道具の名前は `tool_name`、コマンドは `tool_input.command`。`tool_name` が `Bash` か `PowerShell` でなければ拒否する)。フックは確かめられなければ拒否する(fail closed。`onFailure: "block"`)。エージェントには `EnterWorktree` と `ExitWorktree` を `disallowedTools` で禁じ、`Agent` の `isolation: "worktree"` はガードが拒否する。
- SDK は `allowedTools` / `disallowedTools` を `,` でつないで CLI に渡すので、道具の名前と型(`mcp__tsumugi__*` など)に `,` を入れない。
- PATH を歩く `lookPath(cmd, env?)` は `proc.ts` から全 OS で公開する(Go の `exec.LookPath`。claude の場所を探すのに使う)。POSIX は PATH の上の、ディレクトリでなく実行の権限が付いたファイルを探し、作業ディレクトリ・空の項目・相対の項目は見ない。見つからなければ `exec: "<cmd>": executable file not found in $PATH`。Windows は下の決まりのまま。
- 子が終わっても孫(ssh など)が出力を持ったままのときは、Go の `cmd.WaitDelay` と同じく 2 秒で待つのをやめ、親の側のパイプを閉じて、それまでに読めた分を結果にする(Go が `exec.ErrWaitDelay` を成功として扱うのと同じ。孫はそのあと書けば EPIPE で終わる)。決着したあと(取り消しのときも)はパイプを閉じ、出力を溜めない。
- 子が終わったあと、この 2 秒を待っているあいだに取り消されたときは、出力が閉じるのと 2 秒が過ぎるのと、どちらが先かで決まる。出力が先に閉じれば `signal.reason` で投げ、2 秒が先なら結果を返す(resolve しうる)。
- Windows で起動できるのは PATH の上の `.exe` だけ。`.cmd` / `.bat` は起動しない(段階 4 で決めた: claude も `claude.exe` だけで、`claude.cmd` には対応しない)。作業ディレクトリは探さない(Go の `ErrDot` と同じく、利用者のリポの中の `gh.exe` などを起動しないため)。`run` が自分で PATH(`env` で渡したものがあればそれ)を歩いて絶対パスにしてから起動し、PATH の相対のディレクトリは見ない。`cmd` に区切り(`\` `/` `:`)があれば探さずにそのまま使う。調べられない項目(ファイルを指す、権限が無いなど、`stat` が投げるもの)は、Go と同じく飛ばして次を見る。見つからなければ `exec: "<cmd>": executable file not found in %PATH%` を投げる。macOS の `run` は `spawn` の探し方のまま(Go も POSIX では PATH に `.` があるときだけ作業ディレクトリを見る)。
- 標準出力と標準エラーは UTF-8 として読む。
- テストで外のコマンドを差し替えるところ(Go で `run` のフィールドを持つ `gh`)は、TS でも同じ形の関数をコンストラクタで受ける。git は Go と同じく一時ディレクトリに本物のリポを作って確かめる。

### エラーの包み方

- domain のエラー(`ValidationError` / `NotFoundError` / `ConflictError`)に包む場所と文は Go と同じにする([error-handling](error-handling.md) の infra の項)。git と gh の失敗の理由(標準エラーの末尾など)の切り方も Go のまま。
- Go の `fmt.Errorf("前置き: %w", err)` で domain のエラーでないものは、素の `Error` に `message` を `前置き: ${元の message}`、元のエラーを `{ cause }` で持つ。Go の `errors.New` のような OS の文(`$HOME is not defined`)は Go の文をそのまま使う。
- Go が `%v` で包む壊れた保存データのエラーは、`NotFoundError` と取り違えない形(素の `Error` に `cause` で持つ)にする。`instanceof NotFoundError` で一致させない。

### ログ

- Go の `slog.Warn` / `slog.Error` は `console.warn` / `console.error` にし、文と、2 つめの引数のオブジェクトのキーは Go と同じにする(`{ dir, err }` など。reposcan は Go と同じく `error`。エラーの値は `message(e)` の文)。`console` をログのファイルへ流すのは `main/log.ts`([ts-main](ts-main.md))。

### 文字列

- Go の `strings.TrimSpace` / `EqualFold` / `ToLower` と並べ替えは `domain/strings.ts` を使う([ts-domain](ts-domain.md) の「文字数」)。JS の `trim()` / `toLowerCase()` / `sort()` の既定の比較を使わない(ASCII だけと決まっているところを除く)。
- Go の `%q` は `domain/errors.ts` の `quote`。

### 保存の形式と原子的な書き込み

- 保存するファイルは Go と同じ JSON(`state.json`、`commands.json`、`events/*.jsonl`、溜め置き)で、行の形も Go の `xxxRow` と同じ名前の `type` にする。`xxxRow` は `infra/filestore` の外に出さない。読むときは domain の `newXxx` / `parseXxx` で検証して戻す。
- `version` は Go の最新の版の値から始める。前の版からの移行は持たない。
- 書き込みは Go と同じく一時ファイルに書いてから rename で置き換える。Go が書き込みで守っていること(権限、同じディレクトリに一時ファイルを作るなど)は同じに守る。
- 置き場所は `infra/config` の `appSupportDir()` / `logDir()`(ディレクトリの名前は `dev.kukv.tsumugi`)。Electrobun の API は infra で呼ばない。

### テスト

- Go のテストの訳し方は [ts-domain](ts-domain.md) の「テスト」と同じ(`func TestXxx` 1 つに `describe("TestXxx")` 1 つ、`t.Run` と表の行は `test`、`describe("Test...")` の数を Go のテスト関数の数に合わせる)。
- Go の `t.TempDir()` は `mkdtempSync(path.join(tmpdir(), "tsumugi-<pkg>-"))` で作り、`afterEach` か `finally` で消す。Go の `t.Setenv` に当たる `setenv` は、最初に変える前の値を覚えて `afterEach` で戻す(無かったものは `delete` する)。
- 環境や OS によってテストを飛ばすとき(Go の `t.Skip`)は、ファイルを読み込むときに試して(シンボリックリンクを作れるか、読めないディレクトリを作れるかなど)、`test.skipIf(...)` で飛ばす。テストの中で `return` して抜けない(通ったように見えるため)。試しに作ったものは、作るのに失敗したときも投げずに消す。
- 外のコマンドを使うテストで、Mac でも Windows でも流したいものは、`process.execPath`(テストを流している bun)に `-e` で JS を渡す。`sh` と `cmd.exe` を使わない。
- 各タスクの報告に、Go のテスト関数と TS の `describe` の対応表を入れる。

## Why

- Go と並べて読めるように、置き場所・名前・エラーの文・保存の形式を Go にそろえる。Go のテストをそのまま訳せば、同じ振る舞いになったことを確かめられる。
- コマンドの起動を `run` 1 か所に集めると、シェルを通さないこと、取り消しが子に伝わること、Windows の環境変数と `.exe` の探し方が、すべての呼び出しで同じになる。パスに空白・日本語・`'` があっても壊れない。
- 取り消しで子を止めずに Promise だけを終わらせると、git や gh が裏で動き続け、リポのロックを持ったまま残る。
- app が infra や node に依存すると、テストで差し替えられなくなる。infra が app の値に依存すると、層の向きが崩れる。

## How to apply

✅ `const { code, stdout, stderr } = await run("git", ["-C", repoDir.toString(), "fetch", "origin"], { signal })` / `class Git implements apptask.Git` / `import type * as apptask from "../../app/task/task"` / `test.skipIf(process.platform !== "win32")("...", ...)`
❌ `spawn("git ...", { shell: true })` / `execSync(...)` / `Bun.spawn(...)` を infra の各所で呼ぶ / app で `process.platform` を見る / infra から `import { Service } from "../../app/task/service"` / 壊れた行のエラーを `NotFoundError` で投げる

## 関連

- rule: [ts-domain](ts-domain.md) / [ts-app](ts-app.md) / [ts-main](ts-main.md) / [go-architecture](go-architecture.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md)
