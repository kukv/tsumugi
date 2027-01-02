# 自律開発の判定 段 5: merge-ready と指標の文書

**Goal:** CI、security、証拠の検査が全部通ったときだけ緑になる `merge-ready` を PR に付け、ほかのリポでも使える指標の文書を置く。

**Spec:** `docs/superpowers/specs/2027-01-03-autonomous-dev-gate-design.md` の「merge-ready」「指標の文書」「仕組みが効いていることの確かめ」

## 利用者とリードが決めたこと(2027-01-03)

- `evidence.yml` に job を足し、API で読んで待つ。1 つのワークフローにまとめる案は、今の検査の名前が変わるので採らない。`workflow_run` で結果を書く案は、書く権限が要るので採らない。
- 足す権限は、`merge-ready` の job の `actions: read` と `pull-requests: read` だけ。
- CI だけを流し直したときのために、次に流し直す job を不合格の要約に書く。
- API を読めないあいだは待ち、読めないまま上限に達したら赤にする。スクリプトの上限は、job の `timeout-minutes` より短くする。
- 本文の編集で `changed-tests` が流れ直すのを減らす使い回しは、別の PR で作る。

## 作り

| ファイル | 役割 |
|---|---|
| `backend/scripts/evidence/checks.ts` | API の答えから合否を決める。待つ繰り返しも、API と時計を渡して確かめられる形で置く |
| `backend/scripts/evidence/merge-ready.ts` | job の入口 |
| `.github/workflows/evidence.yml` | `merge-ready` の job と、通っているべき検査の名前の一覧 |
| `docs/autonomous-dev.md` | 指標の文書 |

## 手順

- [x] 判定と、緑にならない見本のテストを作る
- [x] job を足し、actionlint と zizmor を通す
- [x] 指標の文書を書き、設計書に残る危険を足す
- [x] 下書きの PR で、わざと壊した変更を実際の CI に流す。全部戻し、中身が修正のコミットと同じだと確かめる
