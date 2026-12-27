# ハーネス段 4b: 画面の文言の洗い直し Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 決まった対照表どおりに、画面・画面に出るバックエンドの文・OS の通知・設計書の文言を直し、決まりを `web-ui.md` に置く。

**Architecture:** 文言の置き換えだけで、振る舞いは変えない(例外は J12 の 1 分岐)。対照表が正本で、表に無い文言は変えない。

**Tech Stack:** Bun、TypeScript、hutch test、React、Vitest、Oxlint、Oxfmt。

**Spec:** `docs/superpowers/specs/2026-12-27-org-harness-4b-wording-design.md`(付録の対照表 `docs/superpowers/specs/2026-12-27-org-harness-4b-wording-table.md`)

## Global Constraints

- 対照表の「新」の文言をそのまま使う。表に無い文言は変えない。行番号は 559ef72 の時点なので、文で探す。
- 範囲の外: スキル、道具の説明と成功の結果、プロンプト、アプリからエージェントへの知らせ(J15)、コメント、ログ。
- エラーの頭の種類の文(「入力が正しくありません: 」など)は変えない(J13)。
- 文言を確かめているテスト・Story・`frontend/src/testing` の偽物は、新しい文言に合わせる。
- 各タスクの終わりに、触った側の確かめ(backend: `mise run typecheck`・`mise run lint`・`mise run test`、frontend: `mise run web-test`・`mise run web-lint`・`cd frontend && bunx tsc --noEmit`)を通し、`mise run format`・`mise run web-format` を掛けてコミットする。コミットは日本語で、末尾に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

1. バックエンドのエラー文を直したのに、frontend のテストや偽物が古い文で比べている → 各タスクの grep で、表の「今」の文がテスト以外にも残っていないことを確かめる。
2. 「返事待ち」を「対応待ち」にしたとき、spec の「承認待ち」(エージェントの spec の承認)まで変えてしまう → タスク 2 と 4 の grep で、spec の承認待ちが残っていることを確かめる。
3. 切り替えの項目を「〜: オン/オフ」にしたとき、今の状態と逆の文を出す → タスク 2 のテスト。
4. J12 の分岐で、ネットワーク以外の許可確認の文まで変わる → タスク 3 のテスト。
5. 読み上げ(aria-label、sr-only)の文言の取りこぼし → タスク 2 の grep に「指揮」を入れる。

---

### Task 1: 文言の決まりを web-ui.md に置く

**Files:**
- Modify: `.claude/rules/web-ui.md`

- [ ] **Step 1: 決まりを足す**

「画面の配置と操作」の文言の項(「リポジトリ」と書く、の箇条の近く)に、設計の「足す決まり」の 4 項(現場の言葉と例、体言止めと例外、切り替えの項目の形、通知とエラーは短い です・ます)を短い箇条で足す。例の「返事待ち」は「対応待ち」。CLAUDE.md の「rules の書き方」に従う(原則だけ。表は写さない)。`## Why` に 1 行(画面の言葉が揃い、利用者が迷わない)、`## How to apply` に確かめの 1 行(ラベルが体言止めか、通知とエラーに説明を足していないか)を足す。

- [ ] **Step 2: コミット**

```bash
git add .claude/rules/web-ui.md && git commit -m "docs: web-ui の決まりに画面の文言の決まりを足す"
```

### Task 2: 画面の文言を直す

**Files:**
- Modify: 対照表の「ラベル」「通知・エラー(frontend)」の節に挙がった `frontend/src/**` のファイル
- Test: 文言を確かめている `*.test.tsx`、`*.stories.tsx`、`frontend/src/testing/*`

- [ ] **Step 1: 切り替えの項目のテストを書き換える**

`WorkspaceMenu.tsx` の項目は、今は押したときの操作を出している(`specReview` が true なら「spec の承認を求めない」)。これを今の状態を出す形に変える。押したときの動き(`!current.specReview` を渡す)は変えない。ワークスペースのメニューのテスト(`WorkspaceMenu.test.tsx` か `Shell.test.tsx`)で次を比べる:
- `specReview: true` → 項目「spec の承認: オン」。押すと `onToggleSpecReview(name, false)`。
- `specReview: false` → 「spec の承認: オフ」。押すと `(name, true)`。
- `sandbox: true` → 「サンドボックス: オン」、`false` → 「サンドボックス: オフ」。押したときの値は同じく反対。サンドボックスが使えない環境の「サンドボックスなし」はそのまま。

- [ ] **Step 2: 失敗を確かめる**

Run: `cd frontend && bun run test`
Expected: 書き換えたテストが FAIL

- [ ] **Step 3: 表どおりに直す**

表の 2 つの節の行を全部当てる。テストと Story の文言も合わせる。

- [ ] **Step 4: 確かめる**

Run: `mise run web-test && mise run web-lint && (cd frontend && bunx tsc --noEmit)`
Expected: PASS
Run: `git grep -n -E '返事待ち|閉じた|タスクを閉じる|右の欄|成果欄|指揮|答えない' -- frontend/src`
Expected: 出ない
Run: `git grep -n '承認待ち' -- frontend/src`
Expected: spec の承認の待ちだけ

- [ ] **Step 5: コミット**

```bash
git add frontend && git commit -m "refactor: 画面の文言を、決まりに沿って現場の言葉と体言止めに揃える"
```

### Task 3: 画面に出るバックエンドの文と OS の通知を直す

**Files:**
- Modify: 対照表の「バックエンドのエラー文」「タイムラインの知らせ」「OS の通知」の節に挙がった `backend/src/**` のファイル、`backend/src/domain/timeline/ask.ts`
- Test: `backend/src/domain/timeline/ask.test.ts` と、文言を確かめている `*.test.ts`

**Interfaces:**
- Produces: `askText(toolName, input)` は、`toolName === "SandboxNetworkAccess"` のとき `"ネットワーク接続の許可を求めています"` を返す。ほかは今のまま

- [ ] **Step 1: 失敗するテストを書く**

`ask.test.ts`:
```ts
test("ネットワークの許可確認は、ネットワーク接続の許可の文にする", () => {
  expect(askText("SandboxNetworkAccess", { host: "example.com" })).toBe("ネットワーク接続の許可を求めています");
});
test("ほかの道具の許可確認は、今の文のまま", () => {
  expect(askText("Bash", { command: "ls" })).toBe("Bash の実行の許可を求めています");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd backend && hutch test src/domain/timeline/ask.test.ts`
Expected: 1 つめが FAIL

- [ ] **Step 3: 直す**

`askText` に分岐を足す。表の 3 つの節の行を全部当てる(J14 の道具のエラーは語だけ)。テストの期待値も合わせる。

- [ ] **Step 4: 確かめる**

Run: `mise run typecheck && mise run lint && mise run test`
Expected: PASS
Run: 表の 3 つの節の「今」の文のうち特徴のある語(例: `返事待ち`、`道具`、`リポ を`、`版`)で `git grep -n -- backend/src ':!*.test.ts'` を掛け、表の行が残っていないこと(範囲の外の文は残ってよい)

- [ ] **Step 5: コミット**

```bash
git add backend && git commit -m "refactor: 画面に出るバックエンドの文を、決まりに沿って短く揃える"
```

### Task 4: 設計書の文言を合わせる

**Files:**
- Modify: `docs/design.md`(対照表の「docs/design.md」の節)

- [ ] **Step 1: 表どおりに直す**

表の行を全部当てる。ほかの節で、画面の文言を「」で引いている所が表の「今」の文なら、新しい文に合わせる。

- [ ] **Step 2: 確かめる**

Run: `git grep -n -E '返事待ち|右の欄|成果欄|指揮' -- docs/design.md`
Expected: 出ない
Run: `git grep -n '承認待ち' -- docs/design.md`
Expected: spec の承認の待ちだけ

- [ ] **Step 3: コミット**

```bash
git add docs/design.md && git commit -m "docs: 設計書の画面の文言を新しい文言に合わせる"
```
