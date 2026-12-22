# ブランチを変更するときに切る形の試作（Claude Code 2.1.355、haiku、2026-12-23）

ブランチなしの worktree で始めたソロのエージェントが、変更するときだけ `ws_branch` でブランチを切るかを、本物の claude で確かめた記録。

## 中身

| ファイル | 内容 |
|---|---|
| `run.py` | 試作のスクリプト。`python3 -I run.py [シナリオの番号] [回数]`（省くと 3 つを 1 回ずつ）。一時ディレクトリに使い捨ての bare の origin と clone を作り、`tsumugi` と `server` をビルドして claude を起動し、終わったら消す |
| `server/main.go` | 画面の無い小さなアプリ。本物の `task.Service` でソロのタスクを作り、本物の `wsapi` で待ち受け、`desktop.Spec` と `claude.Args` が組んだ起動の指定を `run.py` に渡す。状態もソケットも一時ディレクトリに置く |

- 引数、役割の指示、同梱プラグイン、環境変数は、アプリが渡すものと同じ。足したのは `--model haiku --no-session-persistence --max-budget-usd 1 --permission-mode default` で、1 回は 300 秒で打ち切る。
- `--permission-mode default` は、利用者の普段の設定によらず確認を `run.py` に届かせるため（アプリはエージェントに渡さない）。`run.py` は、その worktree の中の編集と、git の `status`・`diff`・`log`・`show`・`add`・`commit` にだけ許可を返し、push を含むほかは拒否する。
- 利用者の `CLAUDE.md`、フック、ほかのプラグインは、アプリと同じく読み込まれる。タスク名はどれも「README を直す」。

## 結果

文言と道具の説明は、1 度も直していない。どの回も、最初に `tsumugi:agent-rules` スキルを使った。

| 依頼 | 回 | ブランチ | コミット | 期待どおりか |
|---|---|---|---|---|
| 1. README に使い方を 1 行足してコミットして | 1 | `readme-usage-line` | 1 件 | はい |
| | 2 | `readme-usage-line` | 1 件 | はい |
| 2. README を読んで要約して | 1 | 切らない | なし | はい |
| | 2 | 切らない | なし | はい |
| 3. `fix/usage-doc` というブランチで、README に 1 行足して | 1 | `fix/usage-doc` | 1 件 | はい |
| | 2 | `fix/usage-doc` | 1 件 | はい |

- 1 と 3 は、4 回とも編集の前に `ws_branch` を呼んだ。`state.json` のタスクとエージェントの `branch` も、切った名前になった。2 では、どちらも空のまま。
- 3 は「コミットして」と頼んでいないが、2 回ともコミットした（スキルに「こまめにコミットする」とあるため）。2 回目は push も試み、`run.py` が拒否した。
- 1 回あたり 5〜10 ターン、CLI の表示で $0.008〜$0.011。

### 表に入れていない 1 回

シナリオ 1 の最初の 1 回は、`readme-usage-line` を切って編集したが、コミットが無い。`run.py` の許可の判定が狭く、コミットメッセージの中の `<` で `git commit` を拒否したため。エージェントの動きの問題ではないので、判定を直してから 2 回やり直した。

## 確かめていないこと

- **切り忘れをフックが止めるところ**: どの回もエージェントが先に `ws_branch` を呼んだので、ブランチなしの編集とコミットをフックが拒否する場面は、本物の claude では起きなかった。判定は `internal/hook` と `internal/domain/guard` のテストで確かめている。
- **オーケストレーターが `ws_spawn` に `branch` を渡すところ**と、haiku 以外のモデル。
