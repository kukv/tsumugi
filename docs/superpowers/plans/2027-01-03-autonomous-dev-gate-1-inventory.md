# 自律開発の判定 段 1: 棚卸しと決まり Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 手で確かめる 22 項目の行き先を 1 つずつ決め、PR に書くことと、修正のテストの決まりを定める。

**Architecture:** 変えるのは文書だけ。段 2 の機械の検査が読む PR の見出しを、ここで固定する。段 4 は、ここで作る表の「自動(未)」の行を消していく。

**Tech Stack:** Markdown、GitHub の PR テンプレート

**Spec:** `docs/superpowers/specs/2027-01-03-autonomous-dev-gate-design.md`

## Global Constraints

- リポジトリの設定、製品のコード、同梱のスキル(`backend/src/infra/plugin/files/skills/`)は変えない。
- 人の確認や承認を求める文を、テンプレートにも決まりにも書かない。
- `.claude/rules/*.md` は `CLAUDE.md` の「rules の書き方」に従う(原則だけ。決まりは 1 か所)。
- 文書、コミット、PR は日本語で書く。

## Review Focus

文書だけなので、足すテストは無い。次を各タスクの確かめで見る。

- 「確認済み」と書いたのに、そのテストが `skipIf` で Windows では飛んでいる → 「自動(未)」にする。
- 1 つの項目に複数の確かめが混ざり、一部だけ自動になっている → 行を分ける。
- `testing.md` の「手で確かめる」が残り、表と食い違う → 残さない。

---

### Task 1: 手の確認の棚卸し

**Files:**
- Modify: `docs/design.md`(7 節の「E2E で通らないので、手で確かめること」と「Windows の実機で確かめること」)
- Modify: `.claude/rules/testing.md`(「E2E」の最後の箇条)

**Interfaces:**
- Produces: `docs/design.md` の見出し「### 自動の確かめの状況」と、列が `項目 | OS | 行き先 | 確かめている所、または足す所` の表。行き先は `確認済み`・`自動(未)`・`保証しない` の 3 つだけ。段 4 が使う。

- [ ] **Step 1: 22 項目の証拠を探す**

spec の「手で確かめることを無くす」の 2 つの表を出発点に、項目ごとに次を読んで、確かめているテストの名前を探す: `backend/scripts/claude-guard-smoke.ts`、`backend/scripts/codex-guard-smoke.ts`、`e2e/scenarios/`、`backend/src/infra/agent/`、`backend/src/infra/proc/`、`backend/src/app/launch/`、`frontend/src/features/conversation/Composer.test.tsx`、`frontend/src/app/Shell.test.tsx`、`.github/workflows/`。

行き先の決め方:
- `確認済み`: その項目の OS の CI で実際に流れているテストか、済んだリリースがある。ファイルとテストの名前(リリースなら PR か run)を書ける。
- `自動(未)`: 上に当たらず、自動化の方法がある。足す所(E2E、画面のテスト、`claude-guard`、`codex-guard`、リリースの後の job)を書く。
- `保証しない`: 通知とバッジの実際の表示、dmg を初めて開くときの確認、SmartScreen。ほかに足すときは、自動化できない理由を書く。

- [ ] **Step 2: 2 つの節を「### 自動の確かめの状況」の表に置き換える**

22 項目のすべてが、1 行以上になる。Windows の節に混ざっている実機の結果(8 と 13)は、表の右の列に残す。表の前に次を書く。

> 動作の確かめは自動で行い、人の確認には頼らない。「自動(未)」は、確かめがまだ無い所。「保証しない」は自動化できない所で、壊れたら見つけたときに直す。

- [ ] **Step 3: `testing.md` の箇条を置き換える**

`E2E で通らないこと(…)は、…手で確かめる。` を次にする。

> - 自動で確かめられていないことは、[docs/design.md](../../docs/design.md) 7 節の「自動の確かめの状況」に置く。確かめを足したら、その行も直す。

- [ ] **Step 4: 確かめる**

Run: `grep -rn "手で確かめ\|実機で確かめること" docs/design.md .claude/rules CLAUDE.md AGENTS.md README.md`
Expected: 表の前の節の、過去の記録のほかには出ない。

表の「確認済み」の行を 1 つずつ開き、書いたテストの名前がそのファイルにあり、その OS で飛ばされないことを見る。

- [ ] **Step 5: Commit**

`docs: 手で確かめることを棚卸しし、自動の確かめの状況にまとめる`

### Task 2: PR のテンプレートと修正のテストの決まり

**Files:**
- Create: `.github/pull_request_template.md`
- Modify: `.claude/rules/testing.md`(「何を書くか」と「How to apply」)

**Interfaces:**
- Produces: 段 2 の検査が読む見出し `## 種類`・`## 背景`・`## 変更内容`・`## 設計`・`## 確認したこと`・`## AI が決めたこと`・`## 確かめられなかったこと`・`## 関連` と、種類の 4 つの値 `修正`・`機能`・`作り直し`・`そのほか`。

- [ ] **Step 1: テンプレートを次の文で作る**

```markdown
## 種類

<!-- 1 つだけ残す -->
- 修正
- 機能
- 作り直し
- そのほか

## 背景

## 変更内容

## 設計

<!-- 設計書の場所。小さな変更なら「こう操作したら、こう見える」を 1 行ずつ。利用者に見える動作、保存データ、守り、層の構造、判定の仕組みを変えたら、会話で決まったことと日付 -->

## 確認したこと

<!-- 「設計」の 1 行ごとに、確かめるテストの名前。修正なら、直す前のコードで落ちるテストの名前。落とせるテストが無ければ、その理由と代わりの確かめ方。消したか緩めたテストがあれば、その理由 -->

## AI が決めたこと

<!-- 会話で決まっていなかったことと、その理由。無ければ「なし」 -->

## 確かめられなかったこと

<!-- 無ければ「なし」 -->

## 関連
```

- [ ] **Step 2: `testing.md` に足す**

「何を書くか」の最後に:

> - 修正には、直す前のコードで落ちるテストを付ける。確かめの失敗で落ちることを見る(ビルドや読み込みの失敗は数えない)。落とせるテストが書けない修正は、理由と代わりの確かめ方を PR に書く。
> - テストを消すか緩めるときは、理由を PR に書く。

「How to apply」に:

> - [ ] 修正のテストは、直す前のコードで落ちたか

- [ ] **Step 3: 確かめる**

Run: `grep -c '^## ' .github/pull_request_template.md`
Expected: `8`

- [ ] **Step 4: Commit**

`docs: PR のテンプレートと、修正のテストの決まりを足す`

### Task 3: PR を出す

- [ ] **Step 1:** `git push origin HEAD` し、作ったテンプレートに沿って PR を作る(種類は「そのほか」)。設計書と計画のコミットも同じ PR に入る。
- [ ] **Step 2:** `gh pr checks --watch` で CI が全部通ることを見る。落ちたら直す。
