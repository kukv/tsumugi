# 自律開発の判定 段 2: 証拠の検査

**Goal:** 修正の証拠、消えたテスト、テストの安定、人に聞く場所の 4 つを、PR ごとに CI が判定する。

**Spec:** `docs/superpowers/specs/2027-01-03-autonomous-dev-gate-design.md` の「証拠の検査(機械)」「テンプレートに沿わない PR」「AI のレビューが入るまで」

## 利用者とリードが決めたこと(2027-01-03)

- PR のテンプレートに、機械が読む行を足す。
- 「人に聞く変更に当たらない理由」と「判定を緩めていない理由」の行で通すことを認める。理由は要約と注記に出す。
- 判定の側の job では、依存も main の `bun.lock` で入れる。
- 不合格の文は、AI が次に何を直せばよいか分かるものにする。

## 作り

| ファイル | 役割 |
|---|---|
| `.github/workflows/evidence.yml` | `plan`(ubuntu)→ `changed-tests`(macOS、Windows)→ `evidence`(ubuntu。最後の 1 つの合否) |
| `backend/scripts/evidence/body.ts` | PR の本文から、種類と決まった書き出しの行を読む |
| `backend/scripts/evidence/paths.ts` | テスト、人に聞く場所の見分け |
| `backend/scripts/evidence/settings.ts` | テスト・型検査・lint・E2E の流し方を決める設定の変更の見分け |
| `backend/scripts/evidence/bots.ts` | Renovate と Scoop の PR の見分け |
| `backend/scripts/evidence/tests.ts` | テストの一覧を構文で読み、消えたものと緩んだものを見つける |
| `backend/scripts/evidence/results.ts` | テストの結果を読み、証拠と安定を判定する |
| `backend/scripts/evidence/judge.ts` | PR 1 件の判定を組み立てる |
| `backend/scripts/evidence/plan.ts`・`run.ts`・`verdict.ts` | 3 つの job の入口 |

- PR の merge コミットを checkout し、1 つ目の親(base の先頭)との差を PR の変更とする。
- 判定のスクリプトは main を `.judge` に checkout して動かす。main にまだ無いあいだだけ、PR のものを使う。
- `run.ts` は依存を持たず、PR のテストを流して、生の結果をファイルに残すだけにする。合否は別の job の `verdict.ts` が決める。
- E2E のシナリオの 3 回は、ビルドを使い回すため `ci.yml` の `ts` に置く。

## 手順

- [x] 判定(`body`・`paths`・`bots`・`tests`・`results`・`judge`)を、壊した見本と止めすぎの見本のテストと一緒に作る
- [x] 入口と `evidence.yml`、`ci.yml` の E2E の手順を作り、actionlint と zizmor を通す
- [x] テンプレートと設計書(残る危険)を直す
- [x] 過去の修正の PR を `git archive` で書き出して試し、正しく通った、正しく止めた、止めすぎ、見逃しを数える
- [ ] PR を出し、CI を通す
