# TS リファクタリング 1: 土台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** rules を TS 向けに直し、あとの書き換えの安全網（契約の型、RPC の結線、保存データの互換、E2E）を先に置く。

**Architecture:** 本体の動きは変えない。E2E は、Playwright のテストが `bun backend/e2e/server.ts` を子プロセスで起こし、標準入出力の JSON 行で `compose()` の受け手とつなぐ。画面の側は Playwright の `exposeFunction` と `route` でつなぐので、ポートも WebSocket も使わない。

**Tech Stack:** Bun 1.4.5、TypeScript 5.9.3、bun:test、Vitest 5.1.2、@playwright/test 1.66.1（WebKit）、Oxlint 1.98.0

**Spec:** `docs/superpowers/specs/2026-12-28-ts-refactoring-design.md`

## Global Constraints

- 画面の見た目・文言・操作、エージェントやリードに渡す文、保存データの形を変えない。
- 本体に E2E 用の分岐を足さない。`electrobun/view` を読むのは `frontend/src/main.tsx` だけ。E2E の入口は配るビルドに入れない。
- 守りのテスト（`domain/guard`、`infra/agent/guard`、`claude/hook`、`claude/adapter`、`claude/sandbox`、`workspacedir`）には触れない。
- テストは macOS と Windows の両方で通る（E2E は macOS だけで流す）。
- 依存は版を固定して足す（`^` を付けない）。Renovate の PR は混ぜない。
- コメント、コミット、PR は日本語。

## Review Focus

1. 前の版の `state.json`（`role`・`lead` が無い、`orchestrator`、`null`）を開いて保存する → 失わずに今の形で書く（Task 4）。
2. 記録の途中に全 13 種の `kind` と空の項目が混ざる → 読んで書き戻しても 1 バイトも変わらない（Task 4）。
3. 引数の型が同じ要求の取り違え（`discardTask` と `archiveTask`、`renameTask` の `taskId` と `title`） → テストが落ちる（Task 3）。
4. E2E の途中で失敗する → 子プロセスと一時ディレクトリが残らない（Task 5）。
5. E2E が利用者の `~/.claude`・本物の claude・アプリの状態に触れる → 触れない。`HOME` も一時ディレクトリにする（Task 5）。

## 手元で確かめられること

リードのサンドボックスでは、ブラウザの起動、ポート、Hutch の devkit の用意が断られる。`bun test`（`backend/`）、`bun run test`・`bun run lint`・`bunx tsc`（`frontend/`）は動く。バックエンドの型検査と型を使う lint、E2E のブラウザの部分は、draft PR の CI で確かめる。CI で通るまで完了と言わない。

---

### Task 1: rules を TS 向けに直す

**Files:**
- Modify: `CLAUDE.md`、`.claude/rules/*.md`（8 つ）、`docs/design.md`（食い違う所だけ）
- Modify: `backend/src/layers.test.ts`（`isClaudeOnly`、見本のテスト、先頭のコメント）
- Modify: `frontend/.oxlintrc.jsonc`

- [ ] **Step 1:** `layers.test.ts` の見本のテストを先に変える。`infra/filestore/x.ts` の `import { z } from "zod"` は違反 0 件、`infra/git/x.ts` と `app/x.ts` と `domain` からは違反 1 件、`@anthropic-ai/claude-agent-sdk` は `infra/filestore/` からも違反 1 件。
- [ ] **Step 2:** `cd backend && bun test src/layers.test.ts` → FAIL（filestore の zod が違反になる）。
- [ ] **Step 3:** `isClaudeOnly` を SDK だけにし、zod は `infra/agent/claude/` と `infra/filestore/` に許す。もう一度流して PASS。
- [ ] **Step 4:** Oxlint の `no-restricted-imports` に `patterns: [{ "group": ["@radix-ui/*"], "message": "Radix は ui/ の中だけで import する" }]` を足し、`src/ui/**` では Radix だけを許す override を足す（`electrobun/view` の制限は `ui/` でも残す）。`features/` に `import "@radix-ui/react-dialog"` を仮に書いて `bun run lint` が落ちることを確かめ、消して通ることを確かめる。
- [ ] **Step 5:** 設計書の「rules の変更」の表を 8 つの rules と CLAUDE.md の原則 2 に写す。原則 2 は次の文にする:
  > **不在は型で表す**: 無いことが普通にある値は `T | undefined` で返す。無ければ困る検索は `NotFoundError` を投げる。`null` は JSON と React の境界でだけ使う
- [ ] **Step 6:** `grep -rnE 'Maybe|=== で比べ|呼ぶ所が無くても' .claude CLAUDE.md` を見て、古い決まりと食い違う行が残っていないことを確かめる。rules どうしで同じ決まりを 2 か所に書かない。
- [ ] **Step 7:** Commit `docs: rules を TS 向けに直す`（layers.test と Oxlint は別のコミット）。

### Task 2: 契約の区分を union にする

**Files:**
- Modify: `backend/src/rpc/views.ts`、`backend/src/rpc/schema.ts`、`backend/src/main/views.ts`
- Modify: `frontend/src/api/client.ts`、`frontend/src/app/agentEvents.ts`、`frontend/src/features/workspace/agentStatus.ts`、`frontend/src/features/conversation/ConversationPane.tsx`、型が通らなくなるテストと `testing/`

**Interfaces（Produces。`rpc/views.ts` に置く）:**
```ts
export type AgentRole = "agent" | "lead";
export type AgentStatus = "stopped" | "starting" | "idle" | "working" | "waiting";
export type ItemKind = "message" | "work" | "permission" | "question" | "error" | "compacted" | "cleared";
export type Speaker = "user" | "assistant";
export type PermissionStatus = "pending" | "allow" | "deny" | "expired";
export type PullRequestState = "draft" | "open" | "merged" | "closed";
export type PullRequestReview = "none" | "required" | "approved" | "changes_requested";
export type PullRequestCI = "none" | "pending" | "success" | "failure";
```
`ItemView.role`・`permission` と `PullRequestView.state`・`review`・`ci` は、使わないときの `""` を足した `X | ""`。メッセージ `agentStatus.status` は `AgentStatus`。`effort` と、`agentEvent.kind`（画面は中身を見ない）は `string` のまま。

- [ ] **Step 1:** 型を変え、`cd frontend && bunx tsc` で落ちる所を一覧する。
- [ ] **Step 2:** 落ちた所を直す。`as` で逃げない。`TimelineItem` は `switch (item.kind)` にし、`default` で `const unknown: never = item.kind` を確かめて `null` を返す（今と同じ見た目）。
- [ ] **Step 3:** `cd frontend && bunx tsc && bun run test && bun run lint`、`cd backend && bun test src/main` → PASS。
- [ ] **Step 4:** Commit `refactor: 契約の区分を文字列の union にする`。

### Task 3: RPC の結線を全部確かめる

**Files:**
- Modify: `backend/src/main/rpc.test.ts`、`frontend/src/api/electrobun.test.ts`

- [ ] **Step 1:** backend の表を書く。どの引数も違う値にし、取り違えると落ちるようにする。
```ts
type Case<K extends keyof Requests> = { params: Requests[K]["params"]; args: unknown[] };
const wiring: { [K in keyof Requests]: Case<K> } = {
  renameTask: { params: { taskId: "task", title: "title" }, args: ["task", "title"] },
  discardTask: { params: { taskId: "task" }, args: ["task"] },
  // 43 個すべて。抜けは型の誤りになる
};
```
  `test.each(Object.keys(wiring))("%s は同じ名前の Service のメソッドに引数を渡し、結果を返す")` で、呼ばれたメソッドの名前と引数を残す `Proxy` の Service を渡し、`calls` が `[[name, ...args]]`、結果が `{ ok: true, value: 印 }` と等しいことを見る。
- [ ] **Step 2:** `rpc.ts` の `discardTask` を仮に `s.archiveTask` にして FAIL、戻して PASS を確かめる。
- [ ] **Step 3:** 表と型が代わりになる `requestKeys` と「受け手は要求と同じ数だけある」を消す。
- [ ] **Step 4:** frontend も同じ形の表 `{ [K in keyof Api]: { args: Parameters<Api[K]>; params: Requests[K]["params"]; value: … } }` を書き、送った要求が `[[name, params]]` だけであることを見る。Step 2 と同じやり方で、落ちることを確かめる。
- [ ] **Step 5:** 両側のテストを流して PASS。Commit `test: RPC の要求 43 個の結線を表で確かめる`。

### Task 4: 保存データの互換を固定する

**Files:**
- Create: `backend/src/infra/filestore/testdata/compat/{current,legacy,legacy-expected}/`（`state.json`、`events/<id>.jsonl`、`outbox`・`contexts`・`commands`・`models`・`applied` のファイル。名前と場所は今の書き出しに合わせる）
- Create: `backend/src/infra/filestore/compat.test.ts`

domain の型はバックエンド 1 と 2 で変わる。このテストは変えずに通す約束なので、**domain の値の形を見ず、読んで書き戻したファイルの中身だけを比べる**。

- [ ] **Step 1:** `current` を作る。リード付きのタスク、エージェント、チェックアウト、アーカイブしたタスク、表示名、モデルの選択、spec の承認待ち、日本語と絵文字の名前、13 種すべての `kind`（`session` `message` `tool_use` `tool_result` `permission_request` `permission_resolved` `turn_end` `error` `rewrite` `notice_sent` `compacted` `cleared` `session_lost`）、添付、答え、`input` のある行と無い行を含める。値は作り物にする（本物のパスやメールアドレスを入れない）。
- [ ] **Step 2:** `legacy` は、`role`・`lead` の無いソロ、`orchestrator` のキーと役割と `orchestrated`、`null` の項目、知らない項目、秒の小数が 9 桁の時刻を含める。
- [ ] **Step 3:** テストを書く。パスは `jsonPaths` で動いている OS に合わせる。
  - `今の形は、読んで書き戻しても 1 バイトも変わらない`: 一時ディレクトリに写して開き、全部の値を読み、別の空の置き場所に保存して、ファイルごとに中身を比べる。
  - `前の版の形は、読んで書き戻すと今の形になる`: `legacy-expected` と比べる。
  - `壊れたファイルは NotFoundError でない Error にする`: 型の違う項目と、途中で切れた JSON の両方。`state.json` は今の動き（警告を返して開く）を確かめる。
- [ ] **Step 4:** `cd backend && bun test src/infra/filestore` → PASS。`encodeEventRow` の項目を 1 つ仮に消して FAIL になることを確かめて戻す。
- [ ] **Step 5:** Commit `test: 保存データの互換を見本のファイルで固定する`。

### Task 5: E2E の仕組みと最初の 1 本

> あとで利用者の判断により、`backend/e2e/` と `frontend/e2e/` と Playwright の設定を、直下の `e2e/`（独立した workspace）にまとめた。下のパスは作ったときのもの。

**Files:**
- Create: `backend/e2e/server.ts`（子プロセスの入口）、`backend/e2e/claude.ts`（偽の claude）、`backend/e2e/server.test.ts`
- Create: `frontend/src/mount.tsx`（描画の共有）、`frontend/e2e/{index.html,main.tsx,fixture.ts,setup.spec.ts}`、`frontend/vite.e2e.config.ts`、`frontend/playwright.config.ts`
- Modify: `frontend/src/main.tsx`、`frontend/package.json`（`@playwright/test` 1.66.1 と `e2e` のスクリプト）、`bun.lock`、`backend/tsconfig.json`・`frontend/tsconfig.json`（`include`）、`frontend/vite.config.ts`（Vitest から `e2e/` を外す）、`mise.toml`（`[tasks.e2e]`）、`.gitignore`、`.github/workflows/ci.yml`、`CLAUDE.md` のコマンド表、`.claude/rules/testing.md`

**Interfaces:**
```ts
// 1 行 1 JSON。標準出力はこれだけに使い、console は標準エラーへ流す
type ToServer = { id: number; method: keyof Requests; params: unknown };
type FromServer = { ready: true } | { id: number; response: unknown } | { message: keyof Messages; payload: unknown };
// frontend/src/mount.tsx
export function mount(root: HTMLElement, deps: { request: Request; subscribe: SubscribeMessages }): void;
// frontend/e2e/fixture.ts: Playwright の fixture
type AppFixture = { page: Page; dir: string; repo: string; restart(): Promise<void> };
```
- 起動: `bun ../backend/e2e/server.ts <一時ディレクトリ>`。その下に `support`（状態）、`repos/app`（裸の origin を持つ git のリポ）、`workspaces` を置く。環境変数の `HOME` と `USERPROFILE` は一時ディレクトリにし、`GIT_CONFIG_GLOBAL` も空のファイルにする。
- 偽の claude は `sessiontest/fake.ts` を使わず（待ち合わせの仕掛けはテスト用）、`Adapter` と `Process` を実装する小さなものにする。文を受けたら `受け取りました: <文>` の返事と `turn_end` を流す。文が `許可` を含むときだけ、先に `permission_request` を流し、答えを待って `許可されました` か `拒否されました` を返す。
- 終わり方: 標準入力が閉じたら `shutdown.run()` を流して終える。fixture は成否によらず子を終わらせ、終わりを待ってから一時ディレクトリを消す。

- [ ] **Step 1:** `server.test.ts` を書く: 子を起こして `ready` を待つ → `settings` が `ready: false` → `saveLocations` → `createWorkspace` → `createTask` → `send` → `timeline` に `受け取りました: こんにちは` がある → 標準入力を閉じると終了コード 0。`cd backend && bun test e2e` → FAIL。
- [ ] **Step 2:** `claude.ts` と `server.ts` を書く → PASS。
- [ ] **Step 3:** `main.tsx` から `mount.tsx` を抜き出す。`main.tsx` に残すのは `Electroview` の組み立てと `mount` の呼び出しだけ。`bunx tsc` と `bun run test` → PASS。
- [ ] **Step 4:** `vite.e2e.config.ts` は `frontend/e2e/index.html` を入口、`frontend/e2e/dist` を出力にする。fixture は `page.route("http://app.test/**")` で `dist` のファイルを返し、`exposeFunction` で要求を子に渡し、子からの `message` を `page.evaluate` で画面に配る。`bunx vite build -c vite.e2e.config.ts` が通り、`bun run build` の出力（`frontend/dist`）に E2E の入口が入らないことを確かめる。
- [ ] **Step 5:** `setup.spec.ts` を書く:「初回の設定からタスクを作り、送った文に返事が出る」。画面の操作だけで、置き場所の設定 → ワークスペースの作成 → リポを選んでタスクを作成 → `こんにちは` を送信 → `受け取りました: こんにちは` が見える。worktree のフォルダができていることも見る。役割と見えている名前で要素を引き、決まった時間で寝ない。フォルダ選びは `pickFolder` が返す値を子の引数で渡す。
- [ ] **Step 6:** CI に job `e2e`（`macos-latest`、上限 15 分）を足す: `bun install --frozen-lockfile` → `bunx playwright install webkit` → `bun run e2e`。失敗したら trace を artifact に残す（保存は 7 日）。action の版の固定は今の書き方に合わせる。
- [ ] **Step 7:** Commit（`test: 画面から本物のバックエンドまでを通す E2E を足す`）、push、draft PR を作り、CI の `e2e` が通ることを見る。

### Task 6: 残りの E2E

**Files:** Create: `frontend/e2e/{permission,close,restart}.spec.ts`

- [ ] **Step 1:** `permission.spec.ts`:「許可の確認に答えると、続きが進む」。`許可をください` を送る → 確認のカードが出る → 許可 → `許可されました`。拒否でも同じに見る。
- [ ] **Step 2:** `close.spec.ts`:「破棄すると、一覧とフォルダから消える」と「アーカイブすると、フォルダは残り、戻せる」。タスクのフォルダが有るか無いかまで見る。
- [ ] **Step 3:** `restart.spec.ts`:「起動し直しても、会話が残る」。1 往復したあと `restart()` し、前の返事が見え、続けて送れる。
- [ ] **Step 4:** それぞれ、本体を仮に壊すと落ちることを 1 つ確かめる（例: 受け手の `discardTask` と `archiveTask` を入れ替えて `close.spec.ts` が落ちる）。手元でブラウザを起こせないので、draft PR に仮のコミットを 1 度だけ push して CI で見て、戻す。
- [ ] **Step 5:** Commit `test: 許可・破棄・再起動の E2E を足す`、push、CI が通ることを見る。

### Task 7: 仕上げ

- [ ] **Step 1:** 手元で動くものを全部流す（`backend`: `bun test`、`bunx oxfmt --check`。`frontend`: `bun run test`・`lint`・`format:check`・`bunx tsc`・`bun run build-storybook`）。
- [ ] **Step 2:** 設計書の「画面と WebSocket でつなぐ」を、標準入出力の形に直す。
- [ ] **Step 3:** ブランチ全体の差分をレビューし、直す。
- [ ] **Step 4:** CI が macOS と Windows の両方で通ったら、PR の本文を `tsumugi:agent-rules` の「PR の本文」に合わせて書き、draft を外して利用者に渡す。rules に追いついていないコードが残ることを本文に書く。
