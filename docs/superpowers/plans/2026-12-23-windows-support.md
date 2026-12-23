# Windows 対応 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 今の macOS 版と同じ機能のまま、tsumugi を Windows(Git Bash と、Windows 版の git・gh・claude)でも動かし、Scoop で配る。

**Architecture:** OS で変わる処理は infra(と `config`)の中で `_windows.go` / `_unix.go` のビルドタグに分け、外に見える関数と型は同じにする。ガードのパスの扱いは domain の純粋な関数にし、OS ではなく worktree のパスの形(ドライブ文字があるか)で Windows の書き方を選ぶので、Mac 上のテストで確かめられる。エージェントを起動する前に、`session.Adapter.Prepare` が「フックが本当に拒否できるか」と「Git Bash があるか」を確かめ、だめなら起動しない。

**Tech Stack:** Go(`golang.org/x/sys/windows`。今は indirect の依存で、直接の依存になる)、Wails v3.1.0、React + TypeScript(`@wailsio/runtime` の `System`)、Vitest、GitHub Actions(`windows-latest`)、Scoop。

**Spec:** `docs/superpowers/specs/2026-12-23-windows-support-design.md`

## この計画の範囲

- **入れる**: プロセスの止め方(Job Object)、ガードのパスの正規化と PowerShell の禁止、同梱プラグインの書き方、起動前の確認(フックと Git Bash)、ターミナルで開く(PowerShell のスクリプト)、場所(`config`)、ログインシェルの取り込みをやめること、ソケットの権限、タスクバーのバッジ、画面のショートカットと上端の余白、テストを Windows で流せる形にすること、CI の Windows の job、タグからのリリースと Scoop の bucket、設計書と rule の更新。
- **入れない**: WSL、自前のタイトルバー、Linux、コード署名、インストーラ、1 つしか起動させない仕組み(single instance)。

## 調べた結果

設計書が「確かめる」とした点を、公式の文書と Wails のソース(v3.1.0。Wails の文書サイトは 403 で読めなかった)で調べた。

| # | 問い | 分かったこと | 出典 |
|---|---|---|---|
| 1a | Windows でフックをどのシェルで動かすか | コマンドのフックは 2 つの形がある。`args` が無い「シェルの形」は `shell` の値で決まり、既定は `"bash"`(Windows では Git Bash、Mac と Linux では `sh`)。Git Bash が無い Windows では既定が `"powershell"` になる。`args` がある「exec の形」はシェルを通さず、`command` を実行ファイルとして直接起動する(Windows では `.exe` であること。空白を含む絶対パスも 1 つの実行ファイルとして扱う) | https://code.claude.com/docs/en/hooks |
| 1b | フックが起動に失敗したら | 既定では、起動できない・0 と 2 以外で終わる・時間切れ・出力の JSON が壊れている、のどれも「失敗」で、道具はそのまま実行される。`"onFailure": "block"`(v2.1.295 以降)を付けると、失敗は終了コード 2 と同じ扱いになり、PreToolUse では道具を止める | https://code.claude.com/docs/en/hooks |
| 1c | フックの環境変数 | フックのプロセスは claude の環境を受け継ぐ(OTEL などの一部は消される)。`${CLAUDE_PLUGIN_ROOT}` などの決まった変数は `command` と `args` の中で置き換わる。任意の環境変数(`${TSUMUGI_BIN}`)が exec の形で置き換わるかは書かれていない | https://code.claude.com/docs/en/hooks 、 https://code.claude.com/docs/en/plugins-reference |
| 1d | `.mcp.json` の `${VAR}` | プロジェクトの `.mcp.json` では `command`・`args`・`env` などで `${VAR}` と `${VAR:-default}` が展開される。プラグインの `.mcp.json` については `${CLAUDE_PLUGIN_ROOT}` などの決まった変数しか書かれていない | https://code.claude.com/docs/en/mcp 、 https://code.claude.com/docs/en/plugins-reference |
| 2a | PowerShell の道具を止める | Git Bash がある Windows では、claude.ai と Console のアカウントで既定で有効。`CLAUDE_CODE_USE_POWERSHELL_TOOL=0` で止まる。Git Bash が無い Windows では自動で有効になる(Bash の道具は無い)。道具の名前は `PowerShell`。PreToolUse のフックには `tool_input.command` で届き、Bash と同じ項目を持つ | https://code.claude.com/docs/en/tools-reference 、 https://code.claude.com/docs/en/setup |
| 2b | Claude Code が Git Bash を探す順 | `CLAUDE_CODE_GIT_BASH_PATH`(名前が `bash.exe`・`sh.exe`・`bash`・`sh` で、ファイルがあるときだけ)→ `C:\Program Files\Git` と `C:\Program Files (x86)\Git` → PATH の `git` のある Git の `bin\bash.exe`(起動したフォルダの下や `node_modules`・`.venv` の下の git は飛ばす) | https://code.claude.com/docs/en/troubleshoot-install |
| 4a | Wails の Windows の通知 | トーストで出る。起動時に HKCU の `Software\Classes\AppUserModelId\<アプリ名>` に表示名と COM の起動クラスを書き、`Software\Classes\CLSID\<GUID>\LocalServer32` に実行ファイルを登録する。押されたトーストは、動いているアプリなら同じプロセスのコールバックに届く。**スタートメニューのショートカットは要らない**。`RequestNotificationAuthorization` は常に true。**`RemoveDeliveredNotification` と `RemoveAllDeliveredNotifications` は何もしない**(答えたあともトーストがアクションセンターに残る) | Wails `pkg/services/notifications/notifications_windows.go`、go-toast `wintoast/registry.go` |
| 4b | Wails のバッジ | Windows ではタスクバーのオーバーレイアイコン。`ServiceStartup` を呼ばないと何もしない(今の `DockBadge` は呼んでいない)。macOS の `Startup` は何もしない | Wails `pkg/services/dock/dock_windows.go`、`dock_darwin_shared.go` |
| 4c | 画面が OS を知る | `@wailsio/runtime` の `System.IsWindows()` は `window._wails.environment` を読むだけで、読み込みの直後はまだ無いことがある(ランタイム自身が「まだ無いとき」の分岐を持っている)。`System.Environment()` は Go に問い合わせて確実に返す | `frontend/node_modules/@wailsio/runtime/dist/system.js`、`drag.js` |
| 5a | Scoop の bucket | `scoop bucket add <名前> <git の URL>` で足したリポジトリに `bucket/` があれば、その中の定義を読む。定義の必須は `version`・`description`・`homepage`・`license`。`url` に `#/tsumugi.exe` を付けると保存名を決められる。`hash` は既定で SHA256 | https://github.com/ScoopInstaller/Scoop/wiki/App-Manifests 、Scoop `lib/buckets.ps1` の `Find-BucketDirectory` |
| 5b | このリポジトリの規則 | `main` は PR とレビュー 1 件と署名付きコミットが要る(ruleset `protect-default-branch` と `require-signed-commits-branch`)。タグの作成も制限されている。CI が `main` に直接 push することはできない | `gh api repos/kukv/tsumugi/rulesets` |

### 調べた結果で変えたこと

- **フックと MCP サーバーは exec の形にし、実行ファイルの絶対パスを書き込む**(両方の OS で同じ 1 つの書き方)。`${TSUMUGI_BIN}` が展開されるかは文書で確かめられない(1c・1d)ので、どちらでも動くよう、`plugin.Install` が書き出すときに埋め込む。シェルを通さないので、`C:\` の引用も、PATH の `bash.exe` が WSL に当たる問題も起きない。
- **フックに `"onFailure": "block"` を付ける**(1b)。フックが起動できないときに黙って素通りする穴を、Claude Code の側でも塞ぐ。起動時の確認はその上に重ねる。
- **PowerShell は 3 重に止める**: `CLAUDE_CODE_USE_POWERSHELL_TOOL=0`、`--disallowedTools PowerShell`、フックの matcher に `PowerShell` を足してガードが必ず拒否する(2a)。
- **Git Bash は tsumugi が Claude Code と同じ順で探し、見つけたパスを `CLAUDE_CODE_GIT_BASH_PATH` で claude に渡す**(2b)。tsumugi の判定と claude の判定がずれない。
- **AppUserModelID のための登録は要らない**(4a)。Scoop の定義のショートカットは、起動のためだけに置く。
- **`DockBadge` に `Start` を足して `ServiceStartup` を呼ぶ**(4b)。
- **bucket はこのリポジトリの `bucket/` に置き、リリースの workflow は定義の更新を PR で出す**(5a・5b)。

## ビルダーに任された点の決定

- **ファイルの分け方**: `xxx_windows.go` と `xxx_unix.go`(先頭に `//go:build !windows`)。テストも同じ(`xxx_windows_test.go` / `xxx_unix_test.go`)。`main.go`・`app`・`domain` には `runtime.GOOS` もビルドタグも置かない。例外は `wsapi` のソケットの権限(Task 4。`wsapi` は標準ライブラリしか使えないので、2 行の分岐をそこに置く)。
- **Job Object**: `golang.org/x/sys/windows` を使う。`cmd.Start` の直後に `AssignProcessToJobObject` で入れ、Job には `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` を付ける(tsumugi が落ちても子が残らない)。止めるときと、claude が終わったあとに残った子を片づけるときは `TerminateJobObject`。Unix の SIGTERM → 猶予 → SIGKILL に当たる「猶予」は Windows では置かない。起動から Job に入れるまでのごく短い間に claude が子を作ると、その子は Job に入らない(Go の `exec` で一時停止したまま起動する手段が無いため。claude は stdin を読むまで子を作らないので、実害は無いとみなす)。
- **ガードのパスの書き方**: `guard.StyleOf(worktree)` が、worktree のパスがドライブ文字(`C:\`、`C:/`)か UNC(`\\`)で始まれば Windows の書き方、それ以外は Unix の書き方を選ぶ。Windows の書き方では、`\` と `/` を同じに扱い、`/c/...`(Git Bash)を `C:/...` にし、大文字と小文字を区別しない。Unix の書き方は今と同じ(大文字と小文字を区別する)。**macOS の判定は変わらない**。
- **ガードの公開の型**: `guard.Decide` は worktree とタスクのディレクトリを `fspath.Abs` ではなく文字列の `guard.Scope` で受ける。`fspath.NewAbs` は動いている OS で絶対パスかを決めるので、Mac 上で `C:\...` の worktree を作れないため。`hook` は今どおり `fspath.NewAbs` で検証してから `String()` を渡す。`go-domain.md` の例外の一覧に足す。
- **同梱プラグイン**: `files/` の `.mcp.json` と `hooks/hooks.json` に `{{TSUMUGI_BIN}}` を書いておき、`plugin.Install` が JSON の文字列として引用した実行ファイルのパスに置き換えてから書く。manifest の sha256 は置き換えたあとの中身で取る(実行ファイルの場所が変わったら、利用者の編集とみなさず書き直す)。`TSUMUGI_BIN` の環境変数は残す(利用者が書き換えて残した古い `hooks.json` が動き続けるように)。
- **起動前の確認**: `session.Adapter` に `Prepare(ctx, opts) (StartOptions, error)` を足し、`session.Manager` がアプリでの起動とターミナルで開く前の両方で呼ぶ。`Prepare` は OS ごとの指定(Windows では Git Bash のパスと PowerShell の禁止)を足し、`opts.GuardProbe` がゼロ値でなければフックを確かめる。断るときは `domain.ErrConflict` で包む(画面に理由がそのまま出る)。
- **フックの確かめ方**: Claude Code と同じように動かす。インストールした `hooks/hooks.json` を読み、PreToolUse で `Write` に当たる command のフックを、exec の形ならそのまま、シェルの形なら Unix では `/bin/sh -c`、Windows では見つけた Git Bash の `-c` で起動する。環境は `os.Environ()` + `opts.Env` + `CLAUDE_PLUGIN_ROOT` / `CLAUDE_PROJECT_DIR`、`${CLAUDE_PLUGIN_ROOT}` は置き換える。stdin には「worktree の外(`opts.GuardProbe`)への Write」の要求を渡し、10 秒以内に `permissionDecision: "deny"` の JSON か終了コード 2 が返れば通す。モデルのトークンは使わない。**限界**: 確かめるのは「書き出した設定と実行ファイルと環境で、フックが拒否すること」まで。Claude Code がそのプラグインのフックを読み込むこと(利用者の `disableAllHooks`、組織の管理設定、プラグインの読み込みの失敗)は確かめられない。そこは実機で確かめる(下の 8)。
- **`GuardProbe`**: エージェントでは `t.Dir.Join(".tsumugi-guard-probe")`(タスクのディレクトリの中で、worktree の外。ファイルは作らない)。オーケストレーターはゼロ値(フックはエージェントにしか働かない)。
- **ターミナルのコマンド**: domain の `TerminalCommand.Expand(quoted string)` は、引用済みの文字列で `{script}` を置き換えるだけにする。引用の仕方と既定のコマンドは `infra/terminal` に置く(`terminal.DefaultCommand()`)。保存が無いときの既定は `app/settings.Service` が埋める(`main.go` が `terminal.DefaultCommand()` を渡す)。
- **Windows のターミナル**: スクリプトは UTF-8(BOM 付き。Windows PowerShell 5.1 は BOM の無いスクリプトを ANSI で読むため)の `.ps1`。claude は PowerShell の `&` ではなく `System.Diagnostics.ProcessStartInfo` で起動し、引数は Go が Windows の規則で 1 本のコマンドラインに組んで `Arguments` に入れる(PowerShell 5.1 は引数の `"` と空文字を壊すため)。設定のコマンドは `cmd.exe /d /s /c "<展開したもの>"` を `SysProcAttr.CmdLine` で渡して動かす。`{script}` は `"` で囲む。既定は `wt.exe powershell -NoProfile -ExecutionPolicy Bypass -File {script}`。
- **場所**: `config.AppSupportDir` は `os.UserConfigDir()` の下の `tsumugi`(`%AppData%\tsumugi`)、`config.LogDir` は `%LOCALAPPDATA%\tsumugi\logs`(`LOCALAPPDATA` が空ならエラー)。
- **画面の OS**: `main.tsx` が描く前に `System.Environment()` を 1 回待ち、`AppContextProvider` に `platform`(`"mac"` / `"windows"`)を渡す。失敗したら `"mac"`。テストと Storybook の既定も `"mac"`。バインディングは変えない。
- **テストを Windows で流す**: テストの中の `/a/b` のような絶対パスは、新しい `fspathtest` を通す(Windows では `C:\a\b` になる)。`sh` のスクリプトで偽のコマンドを作るテストは、Windows では `t.Skip` するか、Windows 用のテストを別に置く。Windows では `-race` を付けない(cgo が要るため)。
- **リリース**: タグ `v*` の push で、Windows の runner が `wails3 build` で exe を作り、`tsumugi-<版>-windows-amd64.exe` として GitHub Releases に置く。続く job が `bucket/tsumugi.json` を書き、GitHub の API で署名付きのコミットを `bucket/v<版>` のブランチに作って PR を出す。`main` に直接は書かない(5b)。`build/` と `Taskfile.yml` は変えない(Windows の exe は `build/windows/Taskfile.yml` のままで作れる)。

## Global Constraints

- 層の依存方向(desktop → app ← infra / domain は横断・逆方向の依存禁止)を守る。OS の違いは infra と `config` に閉じ込め、`main.go`・`app`・`domain` に OS の分岐を書かない(WSL を足すときに探す場所を増やさない)。
- macOS の挙動を変えない。変わるのは次の 3 つだけで、どれも縛りを強める側: フックが exec の形と `"onFailure": "block"` になる、ガードが PowerShell の道具を拒否する、フックが働くことを起動前に確かめる。
- 依存を足さない(`golang.org/x/sys` はもう go.sum にある)。名前付きパイプ(go-winio)は使わない。
- 「nil かつエラー無し」を返さない。新しいドメインエラーと `code` を増やさない。
- `internal/desktop` の公開メソッドと型は変えない(`mise run gen` の差分が出ないこと)。
- `build/` と `Taskfile.yml` に手を入れない。`frontend/bindings/` を手で直さない。
- 自動のテストから本物の claude と gh を呼ばない。ファイルを書くテストは `t.TempDir()` の下だけ。
- 文言は次の通り:
  - 「Git Bash が見つからないため、エージェントを起動しません。Git for Windows を入れるか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe の場所を設定してください。」
  - 「フックが働くことを確かめられないため、エージェントを起動しません: <理由>」
  - 「tsumugi: PowerShell の道具は使えません。Bash を使ってください。」
  - ショートカットの表示: Windows では `Ctrl+Enter`、`Ctrl+Shift+S`、`Ctrl+O`、`Ctrl+1`〜`Ctrl+5`(「Ctrl+Enter で送信」)。
- Windows でしか流れないテストは手元(macOS)では流せない。手元では `GOOS=windows go vet ./...` と `GOOS=windows golangci-lint run` でコンパイルと lint を確かめ、テストは CI の `windows` の job(Task 3 で足す)で確かめる。
- 画面の文言、コメント、コミットメッセージは日本語。コミットの末尾に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` を付ける。

## Review Focus

1. **Windows の Edit で、大文字と小文字や区切りが worktree と違うパス**(`c:/users/me/T/API/a.go`、worktree は `C:\Users\me\t\api`): 中なら通り、`C:\Users\me\t\api-2\x` や `..` で外に出るものは拒否する。→ Task 2 の `TestDecideEditWindows`。
2. **Bash のコマンドに、ほかの worktree を Git Bash の書き方や `\` の書き方で書く**(`cat /c/Users/me/t/web/a`、`cat "C:\\Users\\me\\t\\WEB\\a"`): 拒否する。→ Task 2 の `TestDecideBashWindowsSibling`。
3. **ターミナルで開くとき、argv と env に `'`・`$`・`"`・改行・空文字・日本語・末尾の `\` が入る**: claude が受け取る引数と環境変数が、渡したものと 1 文字も違わない。→ Task 7 の `TestPowerShellScriptRoundTrip`(Windows)。
4. **claude の子(MCP サーバー)がさらに孫を作り、孫が stdout を持ったまま残る**: `Stop` で子も孫も消え、`Events` が閉じる。→ Task 1 の `TestProcessStopKillsJob`(Windows)。
5. **実行ファイルのパスに空白と日本語が入る**(`C:\Users\山田 太郎\scoop\apps\tsumugi\current\tsumugi.exe`): `hooks.json` と `.mcp.json` が正しい JSON になり、起動前の確認が通る。→ Task 5 の `TestInstallEmbedsSelfBin` と Task 6 の `TestCheckHookWithRealHook`。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `internal/infra/claude/{process.go,group_unix.go,group_windows.go}` | プロセスと子の止め方 |
| `internal/infra/claude/{prepare.go,prepare_unix.go,prepare_windows.go,hookcheck.go,gitbash_windows.go}` | 起動前の確認 |
| `internal/domain/guard/{guard.go,pathstyle.go}`、`internal/hook/hook.go` | パスの正規化、PowerShell の拒否、ドライブ文字のあるパスをたどる |
| `internal/domain/fspath/fspathtest/fspathtest.go` | テストの絶対パスを OS の形にする(新規) |
| `internal/config/{config.go,config_unix.go,config_windows.go}` | アプリの状態とログの場所 |
| `internal/infra/shellenv/{shellenv.go,shellenv_windows.go}` | Windows では取り込まない |
| `internal/wsapi/{server.go,perm_unix.go,perm_windows.go}` | ソケットの権限 |
| `internal/infra/plugin/{plugin.go,files/.mcp.json,files/hooks/hooks.json}` | 実行ファイルのパスを書き込む |
| `internal/app/session/{cli.go,manager.go,sessiontest/}`、`internal/desktop/spec.go` | `Prepare` と `GuardProbe` |
| `internal/domain/settings/settings.go`、`internal/app/settings/service.go`、`internal/infra/filestore/settings.go`、`internal/desktop/service.go` | ターミナルのコマンドの既定を infra から渡す |
| `internal/infra/terminal/{terminal.go,script_zsh.go,script_powershell.go,open_unix.go,open_windows.go}` | ターミナルで開く |
| `internal/desktop/notifier.go`、`main.go` | バッジの起動、配線 |
| `frontend/src/app/{platform.ts,AppProviders.tsx,Shell.tsx}`、`frontend/src/main.tsx`、`frontend/src/features/{conversation/Composer.tsx,workspace/WorkspaceMenu.tsx}` | ショートカットと上端の余白 |
| `.github/workflows/{ci.yml,release.yml}`、`bucket/`(リリースの PR で作られる) | CI と配布 |
| `docs/design.md`、`README.md`、`CLAUDE.md`、`.claude/rules/{go-architecture,go-domain,testing}.md` | 記述の更新 |

---

### Task 1: claude のプロセスを OS ごとに止める

Windows でコンパイルできない唯一の本体のコード(`syscall.Kill`、`Setpgid`)を分ける。Windows のテストは Task 3 の CI で初めて流れる。

**Files:**
- Modify: `internal/infra/claude/process.go`(`SysProcAttr`、`signalGroup`、`endGroup` を取り除き、`procGroup` を使う)
- Create: `internal/infra/claude/group_unix.go`、`internal/infra/claude/group_windows.go`
- Modify: `internal/infra/claude/process_test.go`(偽の CLI を `#!/bin/sh` で作るテストと `syscall.Kill` を使う補助を `process_unix_test.go` に移す。`readLines` のテストは残す)
- Create: `internal/infra/claude/process_unix_test.go`、`internal/infra/claude/process_windows_test.go`
- Modify: `internal/infra/git/git_test.go`(`TestRunSucceedsWhenChildHoldsOutput` を `git_unix_test.go` に移す)
- Modify: `go.mod`(`golang.org/x/sys` を直接の依存にする。`go mod tidy`)

**Interfaces:**
- Produces(パッケージの中だけ):
  - `func prepareGroup(cmd *exec.Cmd)` — 起動の前に呼ぶ。Unix は `Setpgid: true`、Windows は何もしない
  - `func attachGroup(cmd *exec.Cmd) (procGroup, error)` — `cmd.Start` の直後に呼ぶ。Windows は Job を作って入れる。失敗したら `start` は claude を kill してエラーを返す
  - `type procGroup interface { kill() error; end() }` — `kill` は Stop の時間切れに使う(Unix はグループに SIGKILL、Windows は `TerminateJobObject`)。`end` は claude が終わったあとに残った子を片づける(Unix は今の `endGroup`、Windows は `TerminateJobObject` して Job のハンドルを閉じる)。もう誰もいなければ何もしない

- [ ] **Step 1: 失敗するテストを書く**

`process_windows_test.go` は、テストの実行ファイル自身を偽の claude にする(`TestMain` で環境変数 `TSUMUGI_FAKE_CLAUDE` を見て分岐する)。
- `TestProcessStopKillsJob`: 偽の claude が自分をもう 1 つ子として起動し、その子がさらに孫を起動して stdout を受け継いだまま眠る。子と孫の pid をファイルに書く。claude は stdin を読まない。`Stop(200 * time.Millisecond)` のあと 2 秒以内に、子と孫のどちらも `windows.OpenProcess` + `WaitForSingleObject` で終わっていて、`Events()` が閉じている。
- `TestProcessExitEndsLeftoverChildren`: 偽の claude が子を残して 0 で終わる。`Events()` が閉じたあと、子が終わっている。

- [ ] **Step 2: Windows でコンパイルが通らないことを確かめる**

Run: `GOOS=windows go vet ./internal/infra/claude/ ./internal/infra/git/`
Expected: FAIL(`syscall.Kill` と `Setpgid` が無い)

- [ ] **Step 3: `group_unix.go` に今の処理を移し、`group_windows.go` を書く**

`process` は `group procGroup` を持ち、`run` は `p.group.end()`、`Stop` は `p.group.kill()` を呼ぶ。Unix の振る舞いは 1 行も変えない。

- [ ] **Step 4: テストとコンパイルを確かめる**

Run: `go test -race ./internal/infra/claude/ ./internal/infra/git/ && GOOS=windows go vet ./... && mise run lint`
Expected: PASS(Windows のテストは Task 3 の CI で流れる)

- [ ] **Step 5: コミット**

```bash
git add internal/infra/claude internal/infra/git go.mod go.sum
git commit -m "feat: Windows では claude と子を Job Object でまとめて止める" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: ガードが Windows のパスの書き方を同じに扱う

**Files:**
- Create: `internal/domain/guard/pathstyle.go`
- Modify: `internal/domain/guard/guard.go`、`internal/hook/hook.go`、`.claude/rules/go-domain.md`(例外の一覧に `guard.Scope`)
- Test: `internal/domain/guard/{guard_test.go,pathstyle_test.go}`、`internal/hook/hook_test.go`、`internal/hook/hook_windows_test.go`

**Interfaces:**
- Produces:
  - `type PathStyle int` と `StyleUnix` / `StyleWindows`
  - `func StyleOf(worktree string) PathStyle`
  - `func (s PathStyle) Canon(p string) string` — Windows: `\` を `/` に、先頭の `/<1 文字>/` か `/<1 文字>` だけを `<大文字>:/` に。たたまない(`..` を残す。resolve に渡すため)。Unix: そのまま
  - `func (s PathStyle) Key(p string) string` — 比べるための形。`Canon` → 連続する `/` をたたむ → `path.Clean` → Windows なら小文字
  - `func (s PathStyle) IsAbs(p string) bool` — Windows: `Canon` したものが `X:/` か `//` で始まる。Unix: `/` で始まる
  - `type Scope struct { Worktree, TaskDir string }` — `TaskDir` が空なら、ほかの worktree を指すかは見ない
  - `func Decide(r Request, s Scope, resolve func(string) string) Decision` — 書き方は `StyleOf(s.Worktree)`。resolve には `Canon` した、`..` をたたむ前のパスを渡す
  - 道具 `PowerShell` は、書き方に関わらず「tsumugi: PowerShell の道具は使えません。Bash を使ってください。」で拒否する
  - Windows の書き方では、git の呼び出しの判定で、語の最後の要素(`/` と `\` の両方で区切る)から大文字と小文字を区別せずに `.exe` を除いて `git` と比べる

- [ ] **Step 1: 失敗するテストを書く**

`pathstyle_test.go`:
- `TestStyleOf`: `C:\a`、`c:/a`、`\\srv\share` は Windows、`/a`、`/c/a` は Unix。
- `TestKeyWindows`: `C:\Users\Me\WT`、`c:/users/me/wt/`、`/c/Users/me/wt`、`C:/Users//me/./wt` の `Key` がすべて `c:/users/me/wt`。`/c` は `c:/`。`StyleUnix.Key("/A") != StyleUnix.Key("/a")`。

`guard_test.go`(今のテストは `guard.Scope{Worktree: "/w"}` の形に直し、期待は変えない。`mustAbs` は消す):
- `TestDecideEditWindows`: worktree `C:\Users\me\t\api`。通る: `C:\Users\me\t\api\a.go`、`c:/users/me/T/API/a.go`、`/c/Users/me/t/api/a.go`、`sub\x.go`(Cwd が worktree)。拒否(理由は worktree の外の文): `C:\Users\me\t\api-2\x`、`C:\Users\me\t\api\..\web\x`、`D:\x`、`\\srv\share\x`。
- `TestDecideBashWindowsSibling`: TaskDir `C:\Users\me\t`、worktree `C:\Users\me\t\api`。拒否: `cat /c/Users/me/t/web/a`、`cat C:/Users/me/t/web/a`、`cat "C:\Users\me\t\web\a"`、`cat "C:\\Users\\me\\t\\WEB\\a"`。通る: `cat /c/Users/me/t/api/a`、`ls C:\Users\me\t`。
- `TestDecideBashWindowsGitExe`: Windows の書き方で `git.exe switch x`、`C:/Git/cmd/git.exe checkout main`、`GIT.EXE worktree add y` を拒否。Unix の書き方の `git.exe switch x` は今どおり通る。
- `TestDecidePowerShell`: どちらの書き方でも、道具 `PowerShell` を上の理由で拒否する。

`hook_windows_test.go`:
- `TestResolveRealPathWithVolume`: `t.TempDir()` の下に、worktree の外を指すディレクトリのリンクを作り(`os.Symlink` が失敗したら `t.Skip`)、`C:\...\link\x` と `C:/.../link/x` のどちらも、リンクの先の実パスになる(ドライブ文字が残る)。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/domain/guard/ ./internal/hook/`
Expected: FAIL(`Scope`、`StyleOf` が無い)

- [ ] **Step 3: 実装する**

`bashTouchesSibling` は、Windows の書き方ではコマンドの写しに `\` → `/`、連続する `/` をたたむ、小文字、をかけてから、`Key(TaskDir)+"/"` と、その Git Bash の書き方(`/c/...`)の 2 つで探す。見つけたパスは `Key` で worktree と比べる。Unix の書き方は今の処理と同じ結果になること(`filepath` の代わりに `path` を使う)。`hook.resolveRealPath` は、`filepath.VolumeName(p)` と区切りから始め、`filepath.FromSlash` してから区切り、絶対のリンク先はそのボリュームから始め直す。`hook.Run` は `guard.Scope{Worktree: worktree.String(), TaskDir: taskDir.String()}` を渡す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./internal/domain/guard/ ./internal/hook/ && GOOS=windows go vet ./internal/hook/ && mise run lint`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/domain/guard internal/hook .claude/rules/go-domain.md
git commit -m "feat: ガードが Windows のパスの書き方と PowerShell の道具を扱う" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: テストを Windows でも流し、CI に Windows の job を足す

**Files:**
- Create: `internal/domain/fspath/fspathtest/fspathtest.go`
- Modify: テストの中に `"/..."` の絶対パスを持つ `_test.go` のすべて(`grep -rln '"/[A-Za-z]' internal --include='*_test.go'` で洗う。2026-12-23 の時点で約 30 ファイル、約 340 か所)
- Modify: `internal/infra/terminal/terminal_test.go`(先頭に `//go:build !windows`。Windows のテストは Task 7)、`internal/infra/shellenv/shellenv_test.go`(`//go:build !windows`)、`internal/infra/github/github_test.go` と `internal/infra/claude/protocol_test.go`(偽のコマンドを `#!/bin/sh` で作るテストの頭で、Windows なら `t.Skip("sh のスクリプトで偽のコマンドを作るため")`)
- Modify: `.github/workflows/ci.yml`、`.claude/rules/testing.md`(`fspathtest` と Windows の job)

**Interfaces:**
- Produces:
  - `func Path(unix string) string` — Unix ではそのまま、Windows では `"C:" + filepath.FromSlash(unix)`
  - `func Abs(t testing.TB, unix string) fspath.Abs` — `fspath.NewAbs(Path(unix))`。失敗したら `t.Fatal`

- [ ] **Step 1: テストの絶対パスを `fspathtest` に通す**

決まり: 各パッケージの `abs` / `mustAbs` / `mustPath` の補助は `fspathtest.Abs` を呼ぶ形にする。`.String()` と比べる期待の文字列は `fspathtest.Path` で作る。JSON の中に入れるパスは `json.Marshal` した値を使う(Windows の `\` を逃がすため)。期待する値の意味は変えない。

- [ ] **Step 2: macOS でテストが通り、Windows でコンパイルできることを確かめる**

Run: `go test ./... && GOOS=windows go vet ./... && mise run lint`
Expected: PASS

- [ ] **Step 3: CI に `windows` の job を足す**

`ci.yml` に `runs-on: windows-latest` の job を足す。手順は checkout(`persist-credentials: false`)→ setup-go(`go-version-file: go.mod`)→ `go vet ./...` → `go test ./...`(`-race` は付けない)→ `go build -o bin/tsumugi.exe .` → setup-node(今の `web` の job と同じ版)→ `frontend` で `npm ci` と `npm test`。action は今の ci.yml と同じ SHA に固定する。`lint` の job には、`golangci-lint` の action をもう 1 回、`env: GOOS: windows` で流す step を足す。

- [ ] **Step 4: CI で確かめる**

ブランチを push し(利用者の許可を得てから)、PR の CI を見る。
Expected: `windows` の job が緑。Task 1 の `TestProcessStopKillsJob` と Task 2 の `TestResolveRealPathWithVolume` が流れて通っている(`go test -v -run 'Job|Volume' ./internal/...` の出力で確かめる)。`workspacedir` の `TestRemoveIfOnlyLinks*` も流れ、リンクの無いワークスペースで壊れないこと(設計書の「ワークスペースのシンボリックリンク」)をここで確かめる(`os.Symlink` が使えない runner なら、リンクを作るテストだけ `t.Skip`)。`wsapi` の権限のテストはここでは落ちてよい(Task 4 で直す)。落ちる場合は、その 1 件だけを Task 4 に回し、ほかは緑にする。

- [ ] **Step 5: コミット**

```bash
git add internal .github/workflows/ci.yml .claude/rules/testing.md
git commit -m "test: テストを Windows でも流し、CI に Windows の job を足す" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: 場所、ソケット、ログインシェル、バッジ

**Files:**
- Modify: `internal/config/config.go`(パッケージのコメント)、Create: `internal/config/config_unix.go`(今の 2 つの関数を移す)、`internal/config/config_windows.go`
- Modify: `internal/infra/shellenv/shellenv.go`(`//go:build !windows`)、Create: `internal/infra/shellenv/shellenv_windows.go`
- Modify: `internal/wsapi/server.go`、Create: `internal/wsapi/perm_unix.go`、`internal/wsapi/perm_windows.go`
- Modify: `internal/desktop/notifier.go`、`main.go`
- Test: `internal/config/config_windows_test.go`、`internal/wsapi/server_test.go`

**Interfaces:**
- Produces:
  - `config.AppSupportDir() (fspath.Abs, error)` と `config.LogDir() (fspath.Abs, error)` — 形は今と同じ。Windows は上の決定の場所
  - `shellenv.Import(ctx context.Context)` — Windows では何もしない
  - `wsapi` の中だけ: `func restrictSocket(path string) error` — Unix は `os.Chmod(path, 0o600)`(失敗はエラー)、Windows は何もせず nil
  - `func (b *DockBadge) Start(ctx context.Context)` — `application.InvokeSync` の中で `dock.ServiceStartup` を呼ぶ。失敗はログに残すだけ(バッジが出ないだけ)。`main.go` が `notifier.Start` の隣で呼ぶ

- [ ] **Step 1: 失敗するテストを書く**

- `TestDirsOnWindows`: `AppSupportDir()` が `os.UserConfigDir()` + `tsumugi`、`LogDir()` が `$LOCALAPPDATA\tsumugi\logs`。`t.Setenv("LOCALAPPDATA", "")` で `LogDir()` がエラー。
- `server_test.go` の権限の確かめ(`0o600` と `ModeSocket`)は、Windows では飛ばす(`runtime.GOOS` で `t.Skip`。権限は Windows では効かない)。待ち受けと `wsproto.Call` の往復のテストは Windows でもそのまま流す。

- [ ] **Step 2: 実装する**

`Center` と `Notifier` のコメントの「macOS の通知センター」を「OS の通知(macOS は通知センター、Windows はトースト)」に直す。`main.go` の冒頭のコメント「macOS のデスクトップアプリ」も直す。

- [ ] **Step 3: 確かめる**

Run: `go test ./... && GOOS=windows go vet ./... && mise run lint`、push して CI
Expected: PASS(`windows` の job で `TestDirsOnWindows` と wsapi のテストが通る)

- [ ] **Step 4: コミット**

```bash
git add internal/config internal/infra/shellenv internal/wsapi internal/desktop/notifier.go main.go
git commit -m "feat: Windows の状態とログの場所、ソケット、バッジを用意する" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 5: 同梱プラグインに実行ファイルのパスを書き込む

**Files:**
- Modify: `internal/infra/plugin/plugin.go`、`internal/infra/plugin/files/.mcp.json`、`internal/infra/plugin/files/hooks/hooks.json`、`main.go`(`startupWarnings` に `self` を渡す)
- Test: `internal/infra/plugin/plugin_test.go`

**Interfaces:**
- Produces:
  - `func Install(dst, manifest fspath.Abs, selfBin string) error`
  - `.mcp.json`: `{"mcpServers":{"ws":{"command":"{{TSUMUGI_BIN}}","args":["mcp"]}}}`
  - `hooks/hooks.json`: matcher `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell`、フックは `{"type":"command","command":"{{TSUMUGI_BIN}}","args":["hook"],"onFailure":"block"}`
  - 置き換えは名前が `.json` で終わるファイルだけ。`{{TSUMUGI_BIN}}` を、`json.Marshal(selfBin)` の前後の `"` を除いたものにする

- [ ] **Step 1: 失敗するテストを書く**

- `TestInstallEmbedsSelfBin`: `selfBin` に `C:\Users\山田 太郎\scoop\apps\tsumugi\current\tsumugi.exe`(文字列として渡すだけ)。書き出した `hooks.json` を JSON として読むと、command が `selfBin` と同じ、args が `["hook"]`、`onFailure` が `block`、matcher に `PowerShell` がある。`.mcp.json` の command も `selfBin`、args は `["mcp"]`。
- `TestInstallRewritesWhenSelfBinChanges`: `A` で入れたあと `B` で入れると、両方のファイルが `B` になる(利用者の編集とみなさない)。
- 今の `TestHooksJSONIsValid` の `/bin/sh` の確かめは、上の形に置き換える。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/infra/plugin/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`install` の中で、`fs.ReadFile` で読んだ中身を置き換えてから `decide` と `sum` に渡す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./... && mise run lint`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/infra/plugin main.go
git commit -m "feat: 同梱プラグインのフックと MCP サーバーを実行ファイルの絶対パスで起動する" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 6: エージェントを起動する前に、フックと Git Bash を確かめる

**Files:**
- Modify: `internal/app/session/cli.go`、`internal/app/session/manager.go`、`internal/app/session/sessiontest/`(偽の Adapter)、`internal/desktop/spec.go`
- Create: `internal/infra/claude/prepare.go`、`prepare_unix.go`、`prepare_windows.go`、`hookcheck.go`、`gitbash_windows.go`
- Test: `internal/app/session/manager_test.go`、`internal/desktop/spec_test.go`、`internal/infra/claude/{hookcheck_test.go,prepare_test.go,gitbash_windows_test.go}`

**Interfaces:**
- Consumes: Task 5 の `plugin.Install(dst, manifest, selfBin)`(テストで本物のプラグインを書き出す)、Task 2 の `hook.Run`
- Produces:
  - `session.StartOptions` に `GuardProbe fspath.Abs`(ゼロ値ならフックを確かめない)
  - `session.Adapter` に `Prepare(ctx context.Context, opts StartOptions) (StartOptions, error)`
  - `Manager.ensureStarted` は `Start` の前に、`Manager.OpenInTerminal` は `WithTerminal(true)` を保存する前に `Prepare` を呼び、返った指定で起動・ターミナルを開く。失敗したら起動も保存もせず、状態を stopped にしてエラーを素通しする
  - `claude.Adapter.Prepare`: `platformOptions(opts)` → `GuardProbe` がゼロ値でなければ `checkHook`
  - `func platformOptions(opts session.StartOptions) (session.StartOptions, error)` — Unix はそのまま。Windows は `findGitBash` して `windowsOptions` を返す
  - `func windowsOptions(opts session.StartOptions, bash string) session.StartOptions` — タグなしのファイルに置く純粋な関数。`Env` に `CLAUDE_CODE_GIT_BASH_PATH=<bash>` と `CLAUDE_CODE_USE_POWERSHELL_TOOL=0`、`DisallowedTools` に `PowerShell`(重ねない)を足す。元の slice を書き換えない
  - `func findGitBash(getenv func(string) string, lookPath func(string) (string, error), exists func(string) bool) (string, error)` — 「調べた結果」2b の順。PATH の git は、その実体の場所から親へ 3 段まで上り、`bin\bash.exe` がある最初のフォルダを使う。見つからなければ上の文言の `ErrConflict`
  - `func checkHook(ctx context.Context, opts session.StartOptions, shell string) error` — 上の「フックの確かめ方」。`shell` は Unix で `/bin/sh`、Windows で Git Bash。待つ上限は変数 `hookCheckTimeout = 10 * time.Second`。だめなら上の文言の `ErrConflict`。理由は「hooks.json を読めません」「Write に当たるフックがありません」「フックを起動できません: <err>」「フックが拒否しませんでした」「フックが時間内に終わりませんでした」のどれか
  - `desktop.Spec`: エージェントの指定に `GuardProbe: t.Dir.Join(".tsumugi-guard-probe")`

- [ ] **Step 1: 失敗するテストを書く**

`manager_test.go`(偽の Adapter に `PrepareErr` と、`Prepare` が足した `Env` を記録する仕組みを足す):
- `TestSendDoesNotStartWhenPrepareFails`: `Prepare` が `ErrConflict` を返すと、`Send` は同じエラー、`Start` は呼ばれず、状態は stopped、イベントに stopped が出る。
- `TestStartUsesPreparedOptions`: `Prepare` が足した `Env` で `Start` が呼ばれる。
- `TestOpenInTerminalDoesNotOpenWhenPrepareFails`: ターミナルは開かず、エージェントの「ターミナルで操作中」は保存されない。

`spec_test.go`: エージェントの `GuardProbe` が `<タスクのディレクトリ>/.tsumugi-guard-probe`、オーケストレーターはゼロ値。

`hookcheck_test.go`(テストの実行ファイル自身を偽のフックにする。`TestMain` で `os.Args[1] == "hook"` なら `os.Exit(hook.Run(os.Stdin, os.Stdout, os.Getenv))`、環境変数 `TSUMUGI_FAKE_HOOK` が `silent` / `exit1` / `sleep` なら、それぞれ何も書かずに 0 で終わる・1 で終わる・眠る):
- `TestCheckHookWithRealHook`: `t.TempDir()/山田 太郎/` にテストの実行ファイルを写し、それを `selfBin` にして `plugin.Install` で本物のプラグインを書き出す。worktree とタスクのディレクトリは `t.TempDir()` の下に作り、`opts.Env` は `desktop.Spec` と同じキー(`WS_ROLE=agent`、`WS_WORKTREE`、`WS_TASK_DIR`)。`checkHook` が nil。
- `TestCheckHookRefuses`: `silent`、`exit1`、`sleep`(`hookCheckTimeout` を短くする)、実行ファイルが無い、`hooks.json` が無い、matcher が `Bash` だけ、のそれぞれで `ErrConflict`、文が「フックが働くことを確かめられないため、エージェントを起動しません: 」で始まる。
- `TestCheckHookShellForm`(Unix のみ): シェルの形 `"$TSUMUGI_BIN" hook` の `hooks.json` で nil。

`prepare_test.go`:
- `TestWindowsOptions`: `CLAUDE_CODE_GIT_BASH_PATH` と `CLAUDE_CODE_USE_POWERSHELL_TOOL=0` が足され、`DisallowedTools` の末尾に `PowerShell` が 1 回だけある(2 回呼んでも 1 回)。元の `opts` は変わらない。

`gitbash_windows_test.go`:
- `TestFindGitBash`: 偽の `getenv` / `lookPath` / `exists` で、環境変数(`git-bash.exe` の名前なら使わない)→ 既定の 2 か所 → PATH の git(`<root>\cmd\git.exe` から `<root>\bin\bash.exe`)の順に選ぶ。どれも無ければ上の文言。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/app/session/ ./internal/desktop/ ./internal/infra/claude/`
Expected: FAIL(`Prepare`、`GuardProbe` が無い)

- [ ] **Step 3: 実装する**

`hookcheck.go` の stdin は `{"hook_event_name":"PreToolUse","session_id":"tsumugi-hook-check","tool_name":"Write","tool_input":{"file_path":<GuardProbe>,"content":""},"cwd":<Cwd>}`。matcher は `|` で分けた名前のどれかが `Write` と同じか、空か `*` なら当たる。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test -race ./... && GOOS=windows go vet ./... && mise run lint`、push して CI
Expected: PASS(`windows` の job で `TestCheckHookWithRealHook` と `TestFindGitBash` が通る)

- [ ] **Step 5: コミット**

```bash
git add internal
git commit -m "feat: エージェントを起動する前に、フックが拒否できることと Git Bash を確かめる" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 7: Windows のターミナルで開く

**Files:**
- Modify: `internal/domain/settings/settings.go`(`Expand(quoted string)`、`DefaultTerminalCommand` と `Default` を消す)、`internal/app/settings/service.go`、`internal/infra/filestore/settings.go`、`internal/desktop/service.go`、`main.go`
- Modify: `internal/infra/terminal/terminal.go`(OS で変わる所を外へ)、Create: `script_zsh.go`(今の `Script` と `quote`)、`script_powershell.go`、`open_unix.go`、`open_windows.go`
- Test: `internal/domain/settings/settings_test.go`、`internal/app/settings/service_test.go`、`internal/desktop/views_test.go`(既定の表示)、`internal/infra/terminal/{script_powershell_test.go,terminal_unix_test.go,terminal_windows_test.go}`(今の `terminal_test.go` は `terminal_unix_test.go` に名前を変える)

**Interfaces:**
- Produces:
  - `func (c TerminalCommand) Expand(quoted string) string`
  - `appsettings.NewService(r Repository, d Dirs, defaultTerminal settings.TerminalCommand) *Service`、`Get` は保存の無いコマンド(ゼロ値)を既定で埋める、`func (s *Service) DefaultTerminal() settings.TerminalCommand`
  - filestore の `Load` は、保存が無ければ `Terminal` をゼロ値のまま返す
  - `func DefaultCommand() settings.TerminalCommand` — Unix は `open -a Terminal {script}`、Windows は `wt.exe powershell -NoProfile -ExecutionPolicy Bypass -File {script}`
  - `func PowerShellScript(dir fspath.Abs, env []string, argv []string) string` — BOM は含めない(書くときに付ける)
  - `func windowsCommandLine(args []string) string` — Windows の `CommandLineToArgvW` で元に戻る形(空は `""`、空白・タブ・`"` を含むか空なら囲む、`"` の前の `\` は倍にして `\"`、囲んだときの末尾の `\` は倍)
  - OS ごと(パッケージの中だけ): `scriptExt`(`.command` / `.ps1`)、`func render(dir fspath.Abs, env, argv []string) []byte`、`func quoteScript(p fspath.Abs) string`、`func shellCommand(ctx context.Context, line string) *exec.Cmd`

- [ ] **Step 1: 失敗するテストを書く**

- domain `TestTerminalCommand`: `{script} {script}` の `Expand("X")` が `X X`。`sh` で動かす確かめは `terminal_unix_test.go` に移す(単一引用符の引用は infra に移ったため)。
- app `TestGetFillsDefaultTerminal`: 保存の無い設定の `Get` が、`NewService` に渡した既定を返す。`DefaultTerminal()` も同じ。
- `script_powershell_test.go`(Mac でも流れる): `TestWindowsCommandLine` の表(`a b` → `"a b"`、`a"b` → `"a\"b"`、`""` → `""`、`a\b` → `a\b`、`a b\` → `"a b\\"`、`日本語` → `日本語`)。`TestPowerShellScriptQuoting`: 1 行目が `Remove-Item -LiteralPath $PSCommandPath -Force`、`it's` は `'it''s'`、env の値の `$HOME` はそのまま単一引用符の中、`WorkingDirectory` と `Set-Location` が dir。
- `terminal_windows_test.go`(Windows のみ。テストの実行ファイル自身を、受け取った引数・環境変数・cwd を JSON でファイルに書く偽の claude にする):
  - `TestPowerShellScriptRoundTrip`: argv に `it's`、`$HOME`、`say "hi"`、`a\nb`、空文字、`日本語`、`a\`、env に `X=it's $HOME "q"`。`powershell -NoProfile -ExecutionPolicy Bypass -File <書いた .ps1>` で流すと、受け取った値が同じで、cwd が dir で、スクリプトが消えている。
  - `TestCommandTerminalRunsCommand` / `ReportsFailure` / `TimesOut` / `RemovesScriptOnFailure`: 今の Unix のテストと同じ内容を、コマンド `powershell -NoProfile -ExecutionPolicy Bypass -File {script}` と `cmd /c exit 3` で。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/domain/settings/ ./internal/app/settings/ ./internal/infra/terminal/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`PowerShellScript` の中身(claude を `ProcessStartInfo` で起動する部分は、この形のとおりに書く):

```powershell
Remove-Item -LiteralPath $PSCommandPath -Force
Set-Location -LiteralPath '<dir>'
$env:<K> = '<v>'
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = (Get-Command -CommandType Application -Name '<argv0>' -ErrorAction Stop | Select-Object -First 1).Source
$psi.Arguments = '<windowsCommandLine(argv[1:])>'
$psi.WorkingDirectory = '<dir>'
$psi.UseShellExecute = $false
$p = [System.Diagnostics.Process]::Start($psi)
$p.WaitForExit()
exit $p.ExitCode
```

単一引用符の中の `'` は `''` にする。`open_windows.go` は `.ps1` を書くときに先頭に UTF-8 の BOM を付ける。env のキーの検証、時間切れ、失敗したときにスクリプトを消す流れは `terminal.go` に共通のまま残す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./... && GOOS=windows go vet ./... && mise run lint && mise run gen && git diff --exit-code frontend/bindings`、push して CI
Expected: PASS(バインディングの差分なし。`windows` の job で `TestPowerShellScriptRoundTrip` が通る)

- [ ] **Step 5: コミット**

```bash
git add internal main.go
git commit -m "feat: Windows では PowerShell のスクリプトで claude をターミナルに開く" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 8: 画面のショートカットと上端の余白を OS に合わせる

**Files:**
- Create: `frontend/src/app/platform.ts`(と `platform.test.ts`)
- Modify: `frontend/src/app/AppProviders.tsx`、`frontend/src/main.tsx`、`frontend/src/app/Shell.tsx`、`frontend/src/features/conversation/Composer.tsx`、`frontend/src/features/workspace/WorkspaceMenu.tsx`
- Test: `frontend/src/app/Shell.test.tsx`、`frontend/src/features/conversation/Composer.test.tsx`、`frontend/src/features/workspace/WorkspaceMenu.test.tsx`

**Interfaces:**
- Produces:
  - `export type Platform = "mac" | "windows"`
  - `export function detectPlatform(): Promise<Platform>`
  - `export function isModShortcut(e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }, p: Platform): boolean` — mac は `metaKey && !ctrlKey`、windows は `ctrlKey && !metaKey`、どちらも `!altKey`
  - `export function keyLabel(p: Platform, key: string, shift?: boolean): string` — mac: `⌘⇧S`、`⌘Enter`、`⌘1`。windows: `Ctrl+Shift+S`、`Ctrl+Enter`、`Ctrl+1`
  - `AppContext` に `platform: Platform`(`AppContextProvider` の省略時は `"mac"`)、`useApp().platform`

- [ ] **Step 1: 失敗するテストを書く**

- `platform.test.ts`: `keyLabel` と `isModShortcut` の上の表。
- `Shell.test.tsx`: `platform="windows"` で描くと、`Ctrl+Shift+S` でサイドバーが開閉し、`Meta+Shift+S` では変わらない。`Ctrl+O` でメニューが開き、`Ctrl+1` で 1 つ目のワークスペースに移る。サイドバーのボタンの title に `Ctrl+Shift+S`、切り替えのボタンの title に `Ctrl+O` が出る。今の mac のテストはそのまま通る。
- `Composer.test.tsx`: windows で `Ctrl+Enter` で送り、`Meta+Enter` では送らない。「Ctrl+Enter で送信」が出て、送信のボタンの title が「送信 Ctrl+Enter」。
- `WorkspaceMenu.test.tsx`: windows で行の kbd が `Ctrl+1`〜`Ctrl+5`。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `mise run web-test`
Expected: FAIL

- [ ] **Step 3: 実装する**

`Shell` の上端の左端は `const lead = fullscreen || platform === "windows" ? 14 : 88`(Windows には信号ボタンが無い)。`window:covered` は Windows では届かないので、今の処理のままでよい。`detectPlatform` は `System.Environment()` の `OS` が `"windows"` なら `"windows"`、それ以外と失敗は `"mac"`。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `mise run web-test && mise run web-lint && cd frontend && npm run build`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add frontend
git commit -m "feat: Windows ではショートカットを Ctrl にし、上端の余白を詰める" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 9: タグからリリースし、Scoop の定義を更新する

**Files:**
- Create: `.github/workflows/release.yml`

**Interfaces:**
- Produces:
  - リリースの添付: `tsumugi-<版>-windows-amd64.exe`(`<版>` はタグから先頭の `v` を除いたもの)
  - `bucket/tsumugi.json`:
    ```json
    {
      "version": "<版>",
      "description": "複数リポのタスクを、リポごとの Claude Code のエージェントで進めるアプリ",
      "homepage": "https://github.com/kukv/tsumugi",
      "license": "Unknown",
      "notes": "Git for Windows と Claude Code(claude)が要ります。",
      "url": "https://github.com/kukv/tsumugi/releases/download/v<版>/tsumugi-<版>-windows-amd64.exe#/tsumugi.exe",
      "hash": "<sha256>",
      "shortcuts": [["tsumugi.exe", "tsumugi"]]
    }
    ```

- [ ] **Step 1: workflow を書く**

`on: push: tags: ["v*"]`。`permissions: {}` を既定にし、job ごとに要るものだけを付ける。
- `build`(`windows-latest`、`contents: write`): checkout → setup-go → setup-node → mise で `wails3`(ci.yml と同じ書き方)→ `wails3 build` → `bin/tsumugi.exe` を添付の名前に写す → `Get-FileHash` で sha256 を出力にする → `gh release create "$TAG" <添付> --generate-notes --verify-tag`(`GH_TOKEN`)。
- `bucket`(`ubuntu-latest`、`needs: build`、`contents: write`、`pull-requests: write`): `jq -n` で上の定義を作る → `gh api` で `main` の先端から `bucket/v<版>` のブランチを作り、`PUT repos/{owner}/{repo}/contents/bucket/tsumugi.json` で書く(API で作るコミットは GitHub が署名する)→ `gh pr create --base main --head bucket/v<版>`。
- action は ci.yml と同じ SHA に固定し、タグや入力の値は `env:` を通してから使う(zizmor の template injection を避ける)。

- [ ] **Step 2: 確かめる**

Run: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.12 -color`(Docker が無ければ PR の security の job の actionlint と zizmor を見る)。`jq` の部分を手元で版 `0.0.0`・hash `00` で流し、出力が上の JSON と同じ形であることを `jq -e '.version and .url and .hash'` で確かめる。
Expected: 指摘なし

- [ ] **Step 3: コミット**

```bash
git add .github/workflows/release.yml
git commit -m "ci: タグで Windows の exe をリリースし、Scoop の定義の更新を PR で出す" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 10: 設計書と rule を直す

**Files:**
- Modify: `docs/design.md`(1 章の「最初は macOS 向け」、2 章のノンゴールの Windows、4 章の制約、6.4 節の起動前の確認、6.5 節の同梱プラグインの書き方、6.6 節のターミナルで開く、6.7 節のショートカット、通知とバッジの Windows の違い、9 章)、`README.md`(Scoop での入れ方: `scoop bucket add tsumugi https://github.com/kukv/tsumugi` と `scoop install tsumugi/tsumugi`、要るもの: Git for Windows・claude・gh)、`CLAUDE.md`(1 行目の「macOS のデスクトップアプリ」)、`.claude/rules/go-architecture.md`(`config` の「Mac 用だけを作る」、mcp の起動のされ方、アプリの状態の置き場所、ログの場所、層の図の `shellenv` と `macwindow`、`session.Adapter` の `Prepare`)

- [ ] **Step 1: `grep -rn -i 'macos\|mac 用\|/bin/sh\|TSUMUGI_BIN\|Library/' docs/design.md README.md CLAUDE.md .claude/rules` で残りを洗い、両方の OS の言い方に直す**

- [ ] **Step 2: 確かめる**

Run: `go test ./... && mise run lint && mise run web-test`
Expected: PASS

- [ ] **Step 3: コミット**

```bash
git add docs README.md CLAUDE.md .claude/rules
git commit -m "docs: Windows 対応を設計書と rule に書く" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

## 実機で確かめること

設計書の「実機で確かめること」1〜8 に加えて、この計画が「確かめられなかった」として決めた点を、Windows の実機で見る。結果は `docs/design.md` 7 章に足す。

1. Claude Code が、プラグインの exec の形のフック(空白と日本語を含む絶対パスの `.exe`)と `onFailure: "block"` を受け付け、Edit の `file_path` に `C:\...` を、Bash のコマンドに `/c/...` などを渡してくること。ガードがどの書き方でも拒否すること(設計書の 4)。
2. Windows で read-only の Bash のコマンドを Claude Code が自分の中で処理するとき(`CLAUDE_CODE_DISABLE_IN_PROCESS_SHELL_READS` の説明)にも、PreToolUse のフックが呼ばれること。
3. `.mcp.json` の絶対パスの exec で ws の MCP が動き、エージェントを止めたあとに claude・MCP サーバー・その子が残らないこと(設計書の 2・3)。
4. `hooks.json` を壊すと起動前の確認で断られ、理由が会話の欄に出ること。`~/.claude/settings.json` に `disableAllHooks: true` を置いたときは、起動前の確認では気づけない(この計画の限界)ことを確かめ、設計書に残す(設計書の 8)。
5. PowerShell の道具が出てこないこと。Git Bash を消すか名前を変えると「Git Bash が見つからない」で断られること。Scoop で入れた git(`~\scoop\shims\git.exe`)だけのときに Git Bash が見つかるか(見つからなければ、文言どおり環境変数で回避できること)。
6. 既定の `wt.exe` で Windows Terminal が開き、claude が worktree で動き、Ctrl+C で claude だけが反応してスクリプトが先に終わらないこと。Windows Terminal が無い環境では、設定のコマンドを `powershell -NoProfile -ExecutionPolicy Bypass -File {script}` に変えれば開けること(設計書の 5)。
7. トーストが出て、押すとその会話に移ること。答えたあともトーストがアクションセンターに残ること(Wails の制限)。アプリを閉じてから古いトーストを押すと、アプリが新しく起動すること。タスクバーのバッジに件数が出ること(設計書の 6)。
8. Scoop で入れたときの `os.Executable()` が `apps\tsumugi\current\tsumugi.exe` を返し、`scoop update` のあとも同梱プラグインのパスが生きていること。SmartScreen で止められないか(設計書の 1)。
9. `%AppData%\tsumugi\ws.sock` で待ち受けられ、2 つ目の tsumugi が「別の tsumugi が動いています」で止まること。ログが `%LOCALAPPDATA%\tsumugi\logs` に残ること(設計書の 7)。
10. npm で入れた claude(`claude.cmd`)でも起動・停止・ターミナルで開くが動くか。動かなければ、ネイティブのインストーラを要件として README に書く。
