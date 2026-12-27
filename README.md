# tsumugi
A desktop app where a lead agent coordinates coding agents across multiple repositories, each agent in its own git worktree

macOS と Windows で動くデスクトップアプリ。

## 要るもの

- [Claude Code](https://code.claude.com/)(`claude`。2.1.327 以降)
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

## 開発

バックエンドは `backend/`(Electrobun と Bun の TypeScript、Claude Agent SDK)、画面は `frontend/`(React と Vite)。設計は [docs/design.md](docs/design.md)。

道具は [mise](https://mise.jdx.dev/) で入れる。Electrobun のビルドの道具 Hutch も、`mise.toml` で入る。

```sh
mise install
```

`bunx electrobun` は使わない。初回に Hutch を入れるとき `~/.zshrc` を書き換えるため。

| コマンド | 内容 |
|---|---|
| `mise run dev` | アプリを開発モードで起動する |
| `mise run build` | アプリをビルドする(出力先は `backend/build/`) |
| `mise run test` | バックエンドのテスト |
| `mise run typecheck` | バックエンドの型の検査 |
| `mise run lint` | バックエンドの Oxlint |
| `mise run format` | バックエンドの整形(Oxfmt) |
| `mise run web-test` | 画面のテスト |
| `mise run web-lint` | 画面の Oxlint |
| `mise run web-format` | 画面の整形(Oxfmt) |
| `mise run release` | 次の版(`yyyy.MM.dd.NNN`)のタグを打って push する(リリースが始まる) |
