# tsumugi
A desktop app where a lead agent coordinates coding agents across multiple repositories, each agent in its own git worktree

macOS と Windows で動くデスクトップアプリ。

## 要るもの

- Claude を使うとき(初期値)は、[Claude Code](https://code.claude.com/)(`claude`。2.1.327 以降)。Windows では、`claude.exe` が入るネイティブのインストーラで入れる(npm の `claude.cmd` は起動できない)
- Codex も使うとき(macOS だけ)は、[Codex](https://developers.openai.com/codex/cli/)(`codex`。0.180.0 以降。`codex login` でログインしておく)。設定の「Codex を使う」でオンにする
- git と、ログイン済みの GitHub CLI(`gh`)
- Windows では [Git for Windows](https://gitforwindows.org/)(Git Bash を使う)と [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)
- Windows で Git を Scoop で入れたときは、環境変数 `CLAUDE_CODE_GIT_BASH_PATH` に `%USERPROFILE%\scoop\apps\git\current\bin\bash.exe` を設定する

## 入れ方

macOS(Apple シリコン)は、[リリース](https://github.com/kukv/tsumugi/releases)の `tsumugi-<版>-macos-arm64.dmg` を開き、tsumugi をアプリケーションのフォルダに入れる。署名していないので、初回は開こうとして止められたあと「システム設定 → プライバシーとセキュリティ」で「このまま開く」を押す。「壊れている」や「開けません」と出て開けないときは、ターミナルで `xattr -dr com.apple.quarantine /Applications/tsumugi.app` を流してから開く。

Windows は [Scoop](https://scoop.sh/) で入れる。最初のリリース(タグ `v*`)で bucket の定義の PR がマージされるまでは使えない。Windows 版は実機で一部だけ確かめた。

```powershell
scoop bucket add tsumugi https://github.com/kukv/tsumugi
scoop install tsumugi/tsumugi
```

前の版(Go 版)の状態の置き場所(`~/Library/Application Support/tsumugi`、Windows は `%AppData%\tsumugi`)は、もう使わない。今の版は `dev.kukv.tsumugi` に保存し、前の版の記録は引き継がない。

## サンドボックスで落ちるコマンド

macOS では、ワークスペースの「サンドボックス」を使う設定(初期値)のとき、Claude と Codex が流すコマンドの書ける所とつなぐ先が縛られる。そのため、次のようなコマンドは落ちる。Windows には掛からない。

| コマンド | 落ちる理由 |
|---|---|
| `docker` | Docker のソケットにつなげない |
| `kubectl` | クラスタにつなげない |
| `mise install` | 道具を入れる場所に書けない(入れた道具を書き換えられないよう、開けていない) |

使いたいときは、自分の Claude の設定 `~/.claude/settings.json` の `sandbox.excludedCommands` に足すと、Claude でも Codex でも、そのコマンドをサンドボックスの外で動かせる。

```json
{
  "sandbox": {
    "excludedCommands": ["docker *", "kubectl *", "mise install *"]
  }
}
```

- 書き方は、許可の規則 `Bash(...)` の中身と同じ。`docker` とだけ書くと引数なしの `docker` にしか一致しないので、`docker *` と書く。
- 外れるのは、1 回の Bash で流すコマンドが全部一致したときだけ。`cd`、リダイレクト、コマンド置換、サブシェルなどを含むと、一致していてもサンドボックスの中で動く。
- 外したコマンドは、サンドボックスの保護なしで、自分と同じ権限で動く。許可の設定によっては確認も出ない。`docker` と `kubectl` はホストやクラスタを操作でき、`docker` はマウントを通じてどのファイルも読み書きできるので、要るものだけを、できるだけ狭く書く(例: `docker compose *`)。
- 止めたいコマンドは、同じファイルの `permissions.deny` に書いておく。例えば `kubectl *` を外しても、`kubectl delete` は動かさないなら、次のようにする。書いた形に当たるものだけが止まり、`kubectl -n dev delete …` のように間に引数が入ると当たらないので、外す側も狭く書く。

```json
{
  "permissions": {
    "deny": ["Bash(kubectl delete *)"]
  }
}
```

Codex では、tsumugi が渡す道具 `ws_exec` が、この設定を読んで外で動かす。Claude と違うところは次のとおり。

- 確認を出さずに動かす。`permissions.deny` と `permissions.ask` の `Bash(...)` か、Codex の rules の `forbidden` と `prompt` に当たるものは断る。
- 読むのは自分の `~/.claude/settings.json`(`CLAUDE_CONFIG_DIR` があれば、その下)だけ。リポの設定と、管理者の設定は読まない。設定を変えると、次のコマンドから効く。
- シェルを通さず、単純なコマンド 1 つだけを動かす。変数、`~` とワイルドカードの展開、対話の入力は使えない。30 分で止まる。
- この道具ができる前に始めた Codex の会話では使えない。新しい会話を始める。

自分の Codex の設定 `~/.codex/config.toml` の権限プロファイルで `~/.ssh` を `deny` にしていると、Codex では SSH での push と、SSH の鍵でのコミットの署名が落ちる(tsumugi は、利用者が禁止した場所を開けない)。秘密でない次の 2 つだけを読めるようにすると通る。プロファイルと公開鍵の名前は、自分のものに合わせる。

```toml
[permissions.dev.filesystem]
"~/.ssh" = "deny"
"~/.ssh/known_hosts" = "read"
"~/.ssh/git_signing_key.pub" = "read"
```

詳しくは、Claude Code の文書の [設定の一覧](https://code.claude.com/docs/en/settings-reference#sandbox-excludedcommands) と [サンドボックスの困りごと](https://code.claude.com/docs/en/sandbox-troubleshooting) を見る。

## 開発

バックエンドは `backend/`(Electrobun と Bun の TypeScript。エージェントは Claude Agent SDK と `codex app-server` で動かす)、画面は `frontend/`(React と Vite)。設計は [docs/design.md](docs/design.md)。

道具は [mise](https://mise.jdx.dev/) で入れる。Electrobun のビルドの道具 Hutch も、`mise.toml` で入る。

```sh
mise install
```

`bunx electrobun` は使わない。初回に Hutch を入れるとき `~/.zshrc` を書き換えるため。

| コマンド | 内容 |
|---|---|
| `mise run dev` | アプリを開発モードで起動する。データはふだん使うアプリと分ける |
| `mise run build` | アプリをビルドする(出力先は `backend/build/`) |
| `mise run test` | バックエンドのテスト |
| `mise run typecheck` | バックエンドの型の検査 |
| `mise run lint` | バックエンドの Oxlint |
| `mise run format` | バックエンドの整形(Oxfmt) |
| `mise run web-test` | 画面のテスト |
| `mise run web-lint` | 画面の Oxlint |
| `mise run web-format` | 画面の整形(Oxfmt) |
| `mise run release` | 次の版(`yyyy.MM.dd.NNN`)のタグを打って push する(リリースが始まる) |
