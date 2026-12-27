# タスクの状態の見せ方 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** サイドバーだけで、対応待ち・作業中・完了(未確認)・動きなしを見分けられるようにする。

**Architecture:** タスクの状態は、メンバーの状態から純粋な関数で決める。「完了」は、ツリーの前後の状態を比べる hook が付け外しし、`localStorage` に残す。`Shell` が hook を呼び、`Sidebar` に渡す。

**Tech Stack:** React 18、TanStack Query、Tailwind CSS v4、Vitest

**Spec:** `docs/superpowers/specs/2026-12-27-task-status-design.md`

## Global Constraints

- バックエンドと契約(`backend/src/rpc/`)は変えない。
- 色は `theme/index.css` のトークンに置く。字と地の比は 4.5:1 以上。状態を色だけで伝えない。
- 文言を出すのは「対応待ち」と「完了」だけ。ほかは読み上げにだけ入れる。

## Review Focus

- ツリーを読み込む前や、取り直しの失敗: 残しておいた「完了」を消さない(Task 1)。
- アプリを開き直す: 「完了」が残り、止まっていただけのタスクには付かない(Task 1)。
- 窓が後ろにあるあいだに終わる: 「完了」が付き、前面に戻ったら消える(Task 2)。
- リードが待ち、エージェントが作業中: 「完了」にせず、作業中と出す(Task 1)。
- エージェントの会話を開いているときに終わる: リードの会話を開くまで「完了」が残る(Task 2)。

### Task 1: 状態の決め方と「完了」の付け外し

**Files:**
- Create: `frontend/src/features/workspace/taskStatus.ts`、`taskStatus.test.ts`
- Create: `frontend/src/features/workspace/useDoneTasks.ts`、`useDoneTasks.test.tsx`

**Interfaces:**
- Produces: `taskActivity(task: TaskView): "waiting" | "working" | "idle"`
- Produces: `nextDone(done: string[], before: ReadonlyMap<string, TaskActivity>, tasks: TaskView[], viewingTaskId: string | null): string[]`
- Produces: `useDoneTasks(workspaces: WorkspaceView[] | undefined, viewingTaskId: string | null): string[]`(保存のキーは `tsumugi.doneTasks`)

- [ ] 失敗するテストを書き、落ちることを確かめる
- [ ] 実装し、通ることを確かめてコミットする

### Task 2: 印とサイドバーに出す

**Files:**
- Create: `frontend/src/app/useWindowFocused.ts`(`useWindowFocused(): boolean`。`document.hasFocus()` と窓の `focus`・`blur`)
- Modify: `frontend/src/theme/index.css`(`--color-done`)、`Tokens.stories.tsx`
- Modify: `frontend/src/ui/StatusGlyph.tsx`(`done` を足し、`stopped` を白抜きの丸に揃え、`LeadGlyph` を消す)と Story
- Modify: `frontend/src/features/workspace/agentStatus.ts`(`done: "完了"`)
- Modify: `frontend/src/features/workspace/Sidebar.tsx`(`doneTaskIds: string[]` を受ける)、テスト、Story
- Modify: `frontend/src/app/Shell.tsx`、`Shell.test.tsx`
- Modify: `docs/design.md` 6.7 節

- [ ] `Sidebar` と `Shell` のテストを書き、落ちることを確かめる
- [ ] 実装し、テスト、lint、整形、型検査、Storybook のビルドが通ることを確かめる
- [ ] Story で見た目を確かめてコミットする
