# クローズ済みのエージェントの削除 Implementation Plan

**Goal:** クローズ済みのエージェントを、自動・画面・リードのどれからでも安全に削除できるようにする。

**Architecture:** domain の `agentdelete.ts` が、何を消してよいかと、消したあとのタスクの形を決める。app の `agentdelete.ts` が 1 体ずつ消し、自動削除(`sweepClosed`)、画面(`deleteAgents`)、リード(`ws_delete`)が同じ関数を使う。

**Spec:** `docs/superpowers/specs/2027-01-02-delete-closed-agents-design.md`

## Review Focus

- 新しく閉じたものが、変更の残る古いもののせいで消えないこと（残す N 体は新しい順に決める）
- ブランチに無いコミットを失わないこと
- 消した番号のブランチを、次のエージェントが使わないこと
- 確認のあとで変更が増えたら消さないこと
- 途中で失敗した削除をやり直せること

## Tasks

- [ ] 1. domain: `closedAt`、`retired`、`overflowing(t, keep)`、`removeAgent`、`deletable`。`planSpawn` は消した名前を飛ばす。設定に `keepClosed`（0〜100 の整数、初期値 5）
- [ ] 2. 保存: `closedAt`・`retired`・`keepClosed` を、無ければ今までどおりの形で読み書きする
- [ ] 3. git: `countStray(worktree, b)`（HEAD のうち、b にも origin にも無いコミットの数）
- [ ] 4. app: `deleteAgents`・`checkDelete`・`sweepClosed`、`closeAgent` の未コミットの確かめ、launch の `stopWorktree` と `isRunning`
- [ ] 5. 道具: `ws_delete`、リードのスキル、時系列の表示
- [ ] 6. 契約と画面: `checkDeleteAgents`・`deleteAgents`・`saveKeepClosed`、ダイアログ、一覧の印、設定の欄
- [ ] 7. `docs/design.md`、全体の検査、レビュー、PR
