テスト
# tsumugi
A desktop app where an orchestrator coordinates coding agents across multiple repositories, each agent in its own git worktree

macOS と Windows で動くデスクトップアプリ。

## 要るもの

- [Claude Code](https://code.claude.com/)(`claude`。2.1.295 以降)
- git と、ログイン済みの GitHub CLI(`gh`)
- Windows では [Git for Windows](https://gitforwindows.org/)(Git Bash を使う)と [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)

## 入れ方

macOS(Apple シリコン)は、[リリース](https://github.com/kukv/tsumugi/releases)の `tsumugi-<版>-macos-arm64.dmg` を開き、tsumugi をアプリケーションのフォルダに入れる。署名していないので、初回は開こうとして止められたあと「システム設定 → プライバシーとセキュリティ」で「このまま開く」を押す。「壊れている」や「開けません」と出て開けないときは、ターミナルで `xattr -dr com.apple.quarantine /Applications/tsumugi.app` を流してから開く。

Windows は [Scoop](https://scoop.sh/) で入れる。最初のリリース(タグ `v*`)で bucket の定義の PR がマージされるまでは使えない。Windows 版は実機で未確認。

```powershell
scoop bucket add tsumugi https://github.com/kukv/tsumugi
scoop install tsumugi/tsumugi
```
