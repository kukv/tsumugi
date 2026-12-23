# tsumugi
A desktop app where an orchestrator coordinates coding agents across multiple repositories, each agent in its own git worktree

macOS と Windows で動くデスクトップアプリ。

## 要るもの

- [Claude Code](https://code.claude.com/)(`claude`。2.1.295 以降)
- git と、ログイン済みの GitHub CLI(`gh`)
- Windows では [Git for Windows](https://gitforwindows.org/)(Git Bash を使う)

## 入れ方

Windows は [Scoop](https://scoop.sh/) で入れる。最初のリリース(タグ `v*`)で bucket の定義の PR がマージされるまでは使えない。

```powershell
scoop bucket add tsumugi https://github.com/kukv/tsumugi
scoop install tsumugi/tsumugi
```

macOS はソースからビルドする(`mise run package`)。
