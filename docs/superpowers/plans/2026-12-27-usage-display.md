# 使用率の表示の直し Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 使用率が Claude の値だと分かるようにし、リセットの時刻とコンテキストのトークン数を常に見えるようにする。

**Architecture:** 画面の 2 部品（`PlanUsage`、`ContextList`）の表示だけを変える。データの取り方と RPC は変えない。CLI の名前は、両方の部品が読む定数 1 つに置く。

**Tech Stack:** React、Tailwind CSS v4、Vitest、Testing Library

**Spec:** `docs/superpowers/specs/2026-12-27-usage-display-design.md`

## Global Constraints

- リセットの書式は、今日なら `HH:mm リセット`、ほかの日なら `M/D HH:mm リセット`。右寄せ。分からなければその段を出さない。
- 見出しは `Claude`。値が 1 つも取れていなければ出さない。
- コンテキストの 2 段目は `Claude ・ 84,000 / 200,000`。取れていなければ名前だけの行にする。
- 触れたときの `84,000 / 200,000（自動圧縮の枠）` は残す。
- `backend/` は変えない。
- 色はトークン名のクラスだけで指定する（`.claude/rules/web-ui.md`）。

## Review Focus

- 週間枠だけ取れない: 見出しと `5h` だけを出す（Task 1）
- 前の日に取った古い値: 触れると `12/25 14:54 に取得` と日付と時刻を出す（Task 1）
- リセットが分からない: 割合は出し、リセットの段だけを省く（Task 1）
- 一度も取れていない、または要求が失敗: 見出しだけが残らず、何も描かない（Task 1。今の `container.innerHTML` のテストが守る）
- コンテキストが取れていない行: `Claude ・` だけの段を出さない（Task 2。ボタンの名前が `aurora` だけであることを確かめる今のテストが守る）

---

### Task 1: プランの使用率

**Files:**
- Modify: `frontend/src/features/workspace/agentStatus.ts`
- Modify: `frontend/src/features/workspace/PlanUsage.tsx`
- Modify: `docs/design.md`（「プランの使用率」の項）
- Test: `frontend/src/features/workspace/PlanUsage.test.tsx`

**Interfaces:**
- Produces: `export const cliName = "Claude"`（`agentStatus.ts`）

- [ ] **Step 1: テストを直す**

`週63%12/29 リセット` の期待値をすべて `週63%12/29 09:00 リセット` にする。最初のテストと「取れていない枠の段は出さない」に、次を足す。

```tsx
expect(screen.getByRole("heading", { name: "Claude" })).toBeTruthy();
```

テストを 1 つ足す。

```tsx
test("前の日に取った値なら、title に日付と時刻を出す", async () => {
  renderUsage(async () => ({ ...usage, takenAt: at(12, 25, 14, 54) }));
  expect((await screen.findByRole("list")).getAttribute("title")).toBe("12/25 14:54 に取得");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd frontend && bun run test src/features/workspace/PlanUsage.test.tsx`
Expected: 見出しが無いことと、日付の書式の違いで FAIL

- [ ] **Step 3: 実装する**

- `cliName` を足す。
- `when(at: string, now: Date): string` を、ほかの日なら `M/D HH:mm` を返すようにする。
- 一覧の上に `h2`（`cliName`、`text-2xs font-semibold`）を置く。`aria-label="プランの使用率"` と `title` は `ul` に残す。
- 各 `li` は、1 段目に枠の名前、`Meter`、割合、2 段目に `text-right` でリセットを置く。固定幅 84px のリセットの列は消す。

- [ ] **Step 4: 通ることを確かめる**

Run: `cd frontend && bun run test src/features/workspace`
Expected: PASS

- [ ] **Step 5: `docs/design.md` の項を Global Constraints の書式と見出しに合わせ、コミットする**

`feat: 使用率に Claude の見出しとリセットの時刻を出す`

### Task 2: コンテキスト

**Files:**
- Modify: `frontend/src/features/conversation/ContextList.tsx`
- Modify: `docs/design.md`（「コンテキストの使用率」の項）
- Test: `frontend/src/features/conversation/SidePanel.test.tsx`

**Interfaces:**
- Consumes: `cliName`（`../workspace/agentStatus`）

- [ ] **Step 1: テストを直す**

全員を並べるテストで、行の文字の期待値を次にする。`title` の期待値は変えない。

```tsx
expect(rows.map((r) => r.textContent)).toEqual(
  ["リード", "aurora", "warden-tf", "nobranch"].map((name) => `${name}42%Claude ・ 84,000 / 200,000`),
);
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd frontend && bun run test src/features/conversation/SidePanel.test.tsx`
Expected: 2 段目が無いので FAIL

- [ ] **Step 3: 実装する**

`ContextRow` のボタンの中を 2 段にする。1 段目は今の名前、`Meter`、割合。2 段目は、値が取れているときだけ `text-2xs text-ink-sub tabular-nums` で出す。

- [ ] **Step 4: 通ることを確かめる**

Run: `cd frontend && bun run test src/features/conversation`
Expected: PASS

- [ ] **Step 5: `docs/design.md` の項に 2 段目を足し、コミットする**

`feat: コンテキストに CLI の名前とトークン数を出す`

### Task 3: 全体の確認

- [ ] **Step 1: まとめて流す**

Run: `cd frontend && bun run test && bun run lint && bun run format:check && bunx tsc && bunx storybook build -o "$TMPDIR/sb" --disable-telemetry`
Expected: すべて成功

- [ ] **Step 2: 見た目を確かめる**

利用者が `mise run storybook` で `features/Sidebar` と `features/SidePanel` の「通常」を見る（サンドボックスの中ではブラウザを起動できない）。

- [ ] **Step 3: push し、PR #57 の本文を実装に合わせる**
