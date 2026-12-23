# Windows 対応の設計

## 目的

利用者が仕事で Windows を使うことになった。tsumugi を、今の macOS 版と同じ機能のまま Windows でも使えるようにする。macOS 版はこれまでどおり使い続ける。

この作業は、リポジトリとワークスペースの置き場所を設定で決める作業(`2026-12-23-repo-locations-design.md`)のあとに行う(利用者の判断)。Windows 版は最初から ghq に頼らない。

## ゴール

- Windows でビルドでき、起動し、macOS 版の機能(ワークスペース、タスク、worktree、エージェントの起動・会話・停止、許可確認、ws の MCP、PreToolUse のガード、ターミナルで開く、返事待ちの通知、ログ)をすべて使える。
- macOS 版の動きは変えない。
- CI で Windows のテストとビルドが毎回流れる。

## やらないこと

- WSL の中の git・claude・リポジトリを使う構成。ただし、あとから足せる形にはしておく(後述)。
- タイトルバーを消して ─ □ × を自前で置く窓(利用者の判断で、Windows 標準のタイトルバーを残す)。
- Linux 対応、コード署名、インストーラ(利用者の判断で、Scoop で配る)。

## 失敗とみなすこと

- ガードが Windows で黙って素通りになること。Windows では動くが worktree の外を編集できてしまう状態は、動かないより悪い。
- macOS 版の挙動が変わること。

## 前提と制約

- 構成は「Windows にそのまま入れる」(利用者の判断)。git、gh、claude は Windows 版を PATH から呼ぶ。リポジトリは、設定したリポジトリの置き場所(`C:\Users\...` の下など)にある。ghq は使わない。
- Claude Code は Windows では Bash の道具を Git Bash で動かす。このため、ガードに届く Bash のコマンドには `/c/Users/...`、`C:/Users/...`、`C:\Users\...` のどの書き方のパスも入りうる。Edit や Write の `file_path` には `C:\...` が来る。
- 層の依存方向(desktop → app ← infra / domain)を守る。OS の違いは infra に閉じ込める。domain は OS で分岐しない純粋な処理のままにする。
- Wails v3 は Windows に対応していて、`build/windows` の雛形がすでにある。

## 作り方の検討

| 案 | 内容 | 判断 |
|---|---|---|
| 1. ビルドタグでファイルを分ける | infra のパッケージの中で `_unix.go` / `_windows.go` に分け、外に見える関数と型は同じにする | **採用**(利用者が選んだ)。`macwindow` と同じやり方。`syscall.Kill` のように Windows に無いものはこの方法でしか分けられない。WSL を足すときも、OS の違いが infra のパッケージに閉じているので、そこに実行時に選ぶ実装を足すだけで済む |
| 2. `runtime.GOOS` で関数の中を分岐する | ファイルは増えない | 不採用。`process.go` はどのみちビルドタグが要り、2 つのやり方が混ざる。分岐が散り、WSL を足すときに探す場所が増える |
| 3. OS の違いをまとめた platform の型を作り、main.go で差し替える | WSL を実行時に選ぶにはいちばん素直 | 不採用。今は Windows 版の 1 つしか差し込まないので、先回りの抽象化になる |

ガードのパスの扱いは、案 1 とは別に domain の純粋な処理として直す(OS で分けず、Mac のテストで確かめられるようにする)。

## 決まっていること

### 窓と画面(利用者の判断)

- Windows では標準のタイトルバーを残す。`Mac` のオプション、`macwindow`、`events.Mac.WindowDidBecomeKey` での調整は macOS のときだけ働く(今もそうなっている)。
- 画面の上端の段で、信号ボタンのために空けている左の余白は、Windows では空けない。全画面の帯(`window:covered`)も Windows では来ない。
- ショートカットは、Windows では ⌘ を Ctrl に置き換える(⌘Enter → Ctrl+Enter、⌘⇧S → Ctrl+Shift+S、⌘O → Ctrl+O、⌘1〜5 → Ctrl+1〜5)。画面の表示(`kbd`、title、「⌘Enter で送信」)も Ctrl の書き方にする。**私の判断**(OS の慣例に合わせる)。

### 各部の置き換え

| 箇所 | macOS(今) | Windows |
|---|---|---|
| `internal/infra/claude/process.go` | `Setpgid` でプロセスグループを分け、`syscall.Kill(-pid)` で SIGTERM → 猶予 → SIGKILL | Job Object に入れ、止めるときは Job ごと終わらせる。MCP サーバーなどの子も一緒に止まること。stdin を閉じて待つまでの流れは同じ |
| `internal/infra/terminal` | zsh のスクリプトを書き、`/bin/sh -c` で設定のコマンドを実行。既定は `open -a Terminal {script}` | PowerShell のスクリプト(.ps1)を書く(最初に自分を消し、cwd に移り、env を設定し、argv を実行)。設定のコマンドは `cmd.exe /c` で実行する。既定は Windows Terminal で開くコマンド(例: `wt.exe powershell -NoProfile -ExecutionPolicy Bypass -File {script}`)。**私の判断**: Git Bash の bash で今の sh のスクリプトを流す手もあるが、PATH の `bash.exe` が WSL の bash に当たることがあるので PowerShell にする |
| `internal/domain/settings` の `Expand` と既定のコマンド | `{script}` を POSIX の単一引用符で囲む。既定は `open -a Terminal` | `{script}` の囲み方と既定のコマンドは OS で変わるので、domain から infra(terminal)へ移すか、infra から渡す。domain は OS で分岐しない |
| `internal/infra/shellenv` | ログインシェルの環境変数を取り込む | 何もしない(GUI のアプリも利用者の環境変数を受け取っている) |
| `internal/config` | `~/Library/Application Support/tsumugi`、`~/Library/Logs/tsumugi` | `%AppData%\tsumugi`(`os.UserConfigDir`)、`%LocalAppData%\tsumugi\logs`。**私の判断**。ワークスペースとリポジトリの置き場所は設定で決まる(置き場所の設定の設計) |
| `internal/wsapi` / `internal/wsproto`(ws のソケット) | Unix ソケット、0600 | Windows 10 1803 以降の AF_UNIX をそのまま使う(Go の `net` が対応している)。`Chmod` は Windows では効かないので、失敗しても止めない形にし、置き場が利用者のプロファイルの下であることで守る。**私の判断**: 名前付きパイプは依存(go-winio)が増えるので、AF_UNIX が CI と実機で動く限り使わない |
| `internal/infra/plugin/files/.mcp.json` | `/bin/sh -c 'exec "$TSUMUGI_BIN" mcp'` | Windows に `/bin/sh` は無い。`TSUMUGI_BIN` を直接起動する形にする。Claude Code が `.mcp.json` の command で環境変数を展開するかは実機で確かめる。展開されなければ、プラグインを書き出すときに実行ファイルのパスを埋め込む |
| `internal/infra/plugin/files/hooks/hooks.json` | `"$TSUMUGI_BIN" hook` | Claude Code が Windows でフックをどのシェルで実行するかを確かめ、Windows で `TSUMUGI_BIN`(`C:\...\tsumugi.exe`)を確実に起動できる書き方にする |
| `internal/desktop/notifier.go` | macOS の通知センター。起動に失敗したら通知しないで続ける | Wails の通知サービス(Windows ではトースト)を使う。押されたときに会話へ移る動きも同じにする。Windows で通知を押して戻ってくるのに AppUserModelID やスタートメニューのショートカットが要るなら、パッケージ側で用意する |
| `build/` と配り方 | `wails3 package` で .app | インストーラは作らない。Scoop で配る(利用者の判断)。タグを push すると、CI が Windows の exe をビルドして GitHub Releases に置き、Scoop の定義(bucket の JSON)も新しい版に書き換える。bucket の置き場所(このリポジトリの中か、別のリポジトリか)はビルダーに任せる。通知を押して戻るのに必要な登録(AppUserModelID)は、Scoop が作るスタートメニューのショートカットか、アプリ自身の登録で行う |

### ガード(domain/guard と hook)

- Edit・Write などの `file_path` と、Bash のコマンドの中のパスを比べる前に、同じ形に正規化する。`C:\a\b`、`C:/a/b`、`/c/a/b`(Git Bash の書き方)、ドライブ文字の大文字と小文字の違いは、同じパスとして扱う。
- この正規化は domain の純粋な関数にし、Windows のパスの例を Mac 上のテストで確かめる。
- `hook.resolveRealPath` は先頭を `\` から始めてたどっているので、ドライブ文字(`filepath.VolumeName`)のあるパスでも正しくたどれるようにする。
- Windows の NTFS は大文字と小文字を区別しないので、worktree の内か外かの比較も大文字と小文字を区別しない。
- **フックが働くかを起動時に確かめる**(利用者の判断): Claude Code は、フックが起動に失敗したり想定外の終わり方をしたりすると、道具をそのまま実行させる。`hooks.json` の書き方が Windows で合わないと、ガードが黙って素通りになる。そこで、エージェントを起動するときに、フックが実際に拒否できることを確かめ、確かめられなければエージェントを起動しない(理由を画面に出す)。確かめ方はビルダーに任せる。
- **PowerShell の道具は禁止する**(利用者の判断): Windows の Claude Code には Bash とは別に PowerShell の道具があり、既定で有効なことがある。今のガードは PowerShell を見ていないので、tsumugi が起動するエージェント(「ターミナルで開く」を含む)では PowerShell の道具を禁止し、Git Bash を必須にする。Git Bash が見つからないときは、エージェントを起動せず理由を出す。
- 分からない書き方のパスに出会ったときは、黙って通さない。今と同じ「最善努力」の範囲で、少なくとも上の書き方はすべて拒否できることをテストで固める。

### ワークスペースのシンボリックリンク

macOS では、ワークスペースのフォルダに、リポジトリの本体へのシンボリックリンクを並べた既存の運用を取り込んでいる。アプリはリンクを作らず、読むだけ。Windows の新しい環境にはリンクが無いので、何もしなくても動く。`RemoveIfOnlyLinks` などのリンクを読む処理は、リンクが無い前提で壊れないことだけを確かめる。

### WSL を将来足すための形

OS の違いは、`claude`(プロセスの起動)、`terminal`、`config`、`git` / `gh` の呼び出し、リポジトリを探す処理、ガードのパスの正規化に閉じている。WSL を足すときは、これらの中に「WSL の中で動かす」実装と、Windows のパスと WSL のパスの変換を足す。今回は、その場所を増やさないこと(main.go や app に OS の分岐を書かない)だけを守る。

### CI

`windows-latest` の job を足し、`go test ./...`、`GOOS=windows` のビルド、画面のテストを流す。今のテストのうち `sh` に頼るもの(terminal のテストなど)は、Windows 用のテストを別に用意する。

## ビルダーに任せること

- Job Object の扱い方(`golang.org/x/sys/windows` を使うかどうかを含む)と、子まで止まったことの確かめ方。
- PowerShell のスクリプトでの引用の仕方(argv と env の値に `'`、`$`、改行、日本語が入っても崩れないこと。今の zsh のテストと同じ内容を確かめる)。
- 画面で OS を知る方法(Wails のランタイムか、バインディングで返すか)。
- 各 OS のファイルの分け方の細部(`_unix.go` / `_windows.go` か `_darwin.go` / `_windows.go` か)。
- `.mcp.json` と `hooks.json` を、両方の OS で同じ 1 つの書き方にできるかどうか。

## 実機で確かめること

手元は macOS なので、次は Windows の実機で確かめる。

1. Scoop で入れて起動し、初回の設定画面で置き場所を決め、ワークスペースとタスクを作れる(worktree ができる)。
2. エージェントを起動し、会話し、許可確認に答え、止められる。止めたあとに claude や MCP サーバーのプロセスが残っていない。
3. ws の MCP(`ws_spawn`、`ws_msg`、`ws_branch` など)が動く。
4. ガードが、`C:\`、`C:/`、`/c/` のどの書き方でも、worktree の外の編集とほかの worktree のパスを含む Bash を拒否する。
5. 「ターミナルで開く」で Windows Terminal が開き、claude がそのタスクの worktree で動く。
6. 返事待ちの通知が出て、押すとその会話に移る。
7. ログが `%LocalAppData%\tsumugi\logs` に残る。
8. フックが働かない状態(`hooks.json` を壊すなど)ではエージェントが起動せず、理由が出る。PowerShell の道具は使えない。
