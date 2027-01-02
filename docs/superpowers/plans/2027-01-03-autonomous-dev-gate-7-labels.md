# 自律開発の判定: 申告をラベルで受け取る

**Goal:** PR の種類と例外をラベルで読み、ラベルと本文の変更ではテストを流し直さない。

**Spec:** `docs/superpowers/specs/2027-01-03-autonomous-dev-gate-design.md` の「申告はラベルで受け取る」「merge-ready」

## 利用者とリードが決めたこと(2027-01-03)

- 事実(`evidence`)と申告(`merge-ready`)を、別のワークフローに分ける。`merge-ready` の名前は変えず、`evidence.yml` の側に同じ名前の job を残さない。
- `Kind:` は複数あってよい。`Kind: Bug Fix` があれば証拠を求める。
- 事実は、合否を見たのと同じ run の同じ回の成果物から読む。無い、形が合わない、別のコミットのものなら緑にしない。
- 修正前の回はどの PR でも流すので、その回の失敗では不合格にしない。
- 結果の使い回しは、要らなくなったので作らない。

## 作り

| ファイル | 役割 |
|---|---|
| `backend/scripts/evidence/judge.ts` | コードから分かる事実を集め、テストの結果を判定する |
| `backend/scripts/evidence/sections.ts` | 本文の見出しと、中身の有無を読む |
| `backend/scripts/evidence/declaration.ts` | ラベルと見出しを、事実と照らす |
| `backend/scripts/evidence/checks.ts` | ほかの検査を待ち、事実の成果物を確かめる |
| `backend/scripts/evidence/format.ts` | PR から来た文字を逃がして出す |
| `facts.ts`・`run-tests.ts`・`evidence.ts`・`gate.ts` | `plan`、`changed-tests`、`evidence`、`merge-ready` の job の入口 |

入口の名前は、前のものから変えた。main に無いあいだは PR のものを使う作りなので、この変更を自分の PR の CI で試せる。

## 手順

- [x] 判定と見本のテスト
- [x] ワークフローを分け、actionlint と zizmor を通す
- [x] テンプレートと文書
- [x] 過去の PR に当て、止めすぎを数える
- [ ] 実際の CI で、ラベルの付け外しを確かめる
