# 小物の直し 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** プランの使用率をサイドバーに、コンテキストの使用率を右の欄に出し、右の欄のエージェントのカードを消し、PR の本文をエージェントが決まりに沿って書くようにする。

**Architecture:** 使用率は SDK の `Query` の 2 つの操作（`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` と `getContextUsage`）を `Process` の境界に足し、`session.Manager` が動いているプロセスに問い合わせて、最後の値を覚える。画面は RPC の要求で取り、ターンの終わりの知らせで取り直す。「PR を作る」は、アプリが `gh pr create` するのをやめ、`Manager.deliver` でエージェントへ知らせを送る。

**Tech Stack:** Bun + TypeScript（`backend/`、テストは `bun:test`）、Claude Agent SDK 0.3.358、React + TanStack Query（`frontend/`）。

**Spec:** `docs/superpowers/specs/2026-12-26-small-fixes-design.md`

## Global Constraints

- 層の向きは main → app ← infra。domain は横断しない。app は SDK の型を知らない（`backend/src/app/session/cli.ts` の境界だけを使う）。
- 「不在」を `undefined` や `null` で返さない。値が無いことは `Maybe`（`backend/src/domain/maybe.ts`）か、RPC では `known: false` のような真偽値で表す。
- RPC の正本は `backend/src/rpc/schema.ts` と `views.ts`。画面は `import type` で読む。`frontend/src/api/contract.ts` の型検査が、`Api` と要求の名前と型の一致を確かめる。
- 一覧は空でも `null` にしない。
- 画面の文言は「リポジトリ」と書き、末尾に「…」を付けない（`.claude/rules/web-ui.md`）。
- プランの使用率は 2 段（`5h` と `週`）で、各段に細い横棒、割合、リセットの時刻。リセットの時刻は今日なら `HH:mm`、ほかの日なら `M/D`。
- コンテキストは右の欄の見出し「コンテキスト」の下に、オーケストレーターとエージェント全員を、名前、細い横棒、割合で並べる。触れるとトークン数と上限（例: `84,000 / 200,000（自動圧縮の枠）`）。上限は SDK の `raw_max_tokens` で、固定の値を持たない。100% を超えたら棒は満タン、割合はそのまま（例: `112%`）。会話の見出しとサイドバーには出さない。
- コンテキストの色を変える閾値は 80（%）。定数にする。
- プランの使用率の更新は 5 分おき（窓が隠れているあいだは止める）と、どれかのセッションのターンが終わったとき。
- 「PR を作ってください」の知らせの送り手は `timeline.fromApp`（`@tsumugi`）。
- 検証のコマンド: `mise run test`、`mise run typecheck`、`mise run web-test`、`mise run web-lint`。

## Review Focus

- **使用率を取れない契約（API キー、`rate_limits_available: false`）**: 行ごと出さない。エラーの通知も出さない。→ Task 2 と Task 4 のテスト。
- **一度取れたあとで取れなくなったとき**（全セッションが止まった、SDK が投げた）: 前の値を、取った時刻を添えて残す。→ Task 2 のテスト。
- **止まっているエージェントのコンテキスト**: 最後に取った値を出す。一度も取れていなければ名前だけを出す（0% と出さない）。→ Task 2 と Task 5 のテスト。
- **「PR を作る」を続けて 2 回押す**: 2 回目は押せない。エージェントのターンが PR 無しで終わったら、また押せる。→ Task 7 のテスト。
- **止まっているエージェントに「PR を作る」**: 再開して届ける。起動に失敗して溜めただけ（`QueuedError`）なら成功として扱う。→ Task 6 のテスト。

---

### Task 1: スキルに PR の本文の決まりを足す

**Files:**
- Modify: `backend/src/infra/plugin/files/skills/agent-rules/SKILL.md`
- Modify: `backend/src/infra/plugin/files/skills/orchestrator/SKILL.md`

**Interfaces:**
- Consumes: なし
- Produces: `agent-rules` の見出し「PR の本文」。Task 6 の知らせの文が、この見出しを名指しする。

- [ ] **Step 1: `agent-rules` に見出し「PR の本文」を足す**

決まり 4（push して PR を作る）の後ろに置く。中身は spec 4.4 の 2 つ（リポのテンプレートがあれば従う。無ければ「背景」「変更内容」「確認したこと」「関連」の 4 項目。各項目の意味は spec のとおり）。

- [ ] **Step 2: `orchestrator` の「利用者への報告」の前に、関連の PR のリンクの決まりを足す**

同じタスクの PR が揃ったら、各 PR の本文の「関連」に、ほかのリポの PR のリンクを `gh pr edit` で足す。

- [ ] **Step 3: プラグインのテストを流す**

Run: `mise run test`
Expected: PASS（`backend/src/infra/plugin/` のテストが、同梱のファイルの写しを確かめる）

- [ ] **Step 4: Commit**

```bash
git add backend/src/infra/plugin/files/skills
git commit -m "feat: スキルに PR の本文の決まりを足す"
```

### Task 2: プロセスに使用率の問い合わせを足し、Manager が覚える

**Files:**
- Create: `backend/src/domain/usage/usage.ts`
- Create: `backend/src/domain/usage/usage.test.ts`
- Modify: `backend/src/app/session/cli.ts`（`Process`）
- Modify: `backend/src/infra/agent/claude/process.ts`（`ClaudeProcess`）
- Modify: `backend/src/infra/agent/claude/fake.test.ts`（`FakeProcess` が `get_usage` と `get_context_usage` の制御要求に答える）
- Modify: `backend/src/app/session/sessiontest/fake.ts`（`Process` に 2 つのメソッド）
- Modify: `backend/src/app/session/manager.ts`
- Test: `backend/src/infra/agent/claude/process.test.ts`、`backend/src/app/session/manager.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `domain/usage`: `class Window { readonly percent: number; readonly resetsAt: Maybe<Date> }`、`class Plan { readonly fiveHour: Maybe<Window>; readonly weekly: Maybe<Window>; readonly takenAt: Date }`、`class Context { readonly percent: number; readonly tokens: number; readonly maxTokens: number; isHigh(): boolean }`（`isHigh` は `percent > highContextPercent`。`export const highContextPercent = 80`）
  - `Process.planUsage(): Promise<Maybe<usage.Plan>>`（`rate_limits_available` が false か、`five_hour` と `seven_day` が両方とも無ければ `ok: false`。投げたときも `ok: false`）
  - `Process.contextUsage(): Promise<Maybe<usage.Context>>`（`getContextUsage({ detail: "summary" })` の `percentage`、`total_tokens`、`raw_max_tokens`。投げたら `ok: false`）
  - `Manager.planUsage(signal?): Promise<Maybe<usage.Plan>>`
  - `Manager.contextUsage(id: agent.ID): Promise<Maybe<usage.Context>>`

- [ ] **Step 1: domain の失敗するテストを書く**

`usage.test.ts` に `describe("TestContextIsHigh")`: `new Context({ percent: 80 }).isHigh()` が false、`81` で true。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd backend && hutch test src/domain/usage`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `domain/usage/usage.ts` を書く**

Produces の 3 つのクラスと定数。コンストラクタは名前付きの引数のオブジェクトを取る（`timeline.Event` と同じ形）。

- [ ] **Step 4: `ClaudeProcess` の失敗するテストを書く**

`process.test.ts` に次を足す。`FakeProcess` は、制御要求 `get_usage` と `get_context_usage` に、テストが渡した応答を返せるようにする。
- `TestPlanUsageReadsWindows`: `rate_limits_available: true`、`five_hour: { utilization: 42, resets_at: "2026-12-26T09:00:00Z" }`、`seven_day: { utilization: 63, resets_at: null }` → `ok: true`、`fiveHour.value.percent === 42`、`weekly.value.resetsAt.ok === false`。
- `TestPlanUsageUnavailable`: `rate_limits_available: false`、`rate_limits: null` → `ok: false`。
- `TestContextUsageOverLimit`: `percentage: 112` → `percent === 112`（切り詰めない）。
- `TestContextUsageReadsPercentage`: `percentage: 42`、`total_tokens: 84000`、`raw_max_tokens: 200000` → `ok: true`、`percent === 42`、`tokens === 84000`、`maxTokens === 200000`。
- `TestUsageFailsQuietly`: 制御要求にエラーで答える → どちらも `ok: false`（投げない）。

- [ ] **Step 5: 流して落ちることを確かめる**

Run: `cd backend && hutch test src/infra/agent/claude/process.test.ts`
Expected: FAIL（`planUsage` が無い）

- [ ] **Step 6: `cli.ts` の `Process` に 2 つを足し、`ClaudeProcess` に実装する**

`planUsage` は `this.#query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` を呼ぶ。`takenAt` には呼んだ時刻を入れる。`resets_at` が null なら `resetsAt` は `ok: false`。両方とも投げずに `ok: false` を返す（SDK の API は試験的で、形が変わりうるため）。`sessiontest/fake.ts` の `Process` には、テストから値を差し込める 2 つのメソッドを足す。

- [ ] **Step 7: 流して通ることを確かめる**

Run: `cd backend && hutch test src/infra/agent/claude`
Expected: PASS

- [ ] **Step 8: `Manager` の失敗するテストを書く**

`manager.test.ts` に次を足す。
- `TestPlanUsageAsksRunningProcess`: 動いているエージェントが 1 体いて、その偽のプロセスが Plan を返す → `ok: true` で同じ値。
- `TestPlanUsageKeepsLastValue`: 一度取れたあと、全エージェントを止める → 前の Plan を返す（`takenAt` は前の値のまま）。
- `TestPlanUsageNoneEver`: 動いているエージェントがいない、一度も取れていない → `ok: false`。
- `TestContextUsageKeepsLastAfterStop`: 動いているあいだに 42 を返し、止めたあと → 42。
- `TestContextUsageUnknown`: 一度も起動していない → `ok: false`。

- [ ] **Step 9: 流して落ちることを確かめる**

Run: `cd backend && hutch test src/app/session/manager.test.ts`
Expected: FAIL

- [ ] **Step 10: `Manager.planUsage` と `Manager.contextUsage` を書く**

`Entry` に `context: Maybe<usage.Context>` を足す。`contextUsage` は、プロセスが動いていれば問い合わせ、取れたら `Entry` に覚えて返す。動いていないか取れなければ、覚えている値を返す。`Manager` に `lastPlan: Maybe<usage.Plan>` を持たせ、`planUsage` は動いているプロセスを登録順に 1 つずつ問い合わせ、最初に取れた値を覚えて返す。どれも取れなければ `lastPlan` を返す。`e.mu` の中で問い合わせを待たない（プロセスを取り出してから、ロックの外で待つ）。

- [ ] **Step 11: 流して通ることを確かめる**

Run: `mise run test && mise run typecheck`
Expected: PASS

- [ ] **Step 12: Commit**

```bash
git add backend/src
git commit -m "feat: プランとコンテキストの使用率をプロセスに問い合わせる"
```

### Task 3: 使用率を RPC で出す

**Files:**
- Modify: `backend/src/rpc/views.ts`、`backend/src/rpc/schema.ts`
- Modify: `backend/src/main/views.ts`、`backend/src/main/service.ts`、`backend/src/main/rpc.ts`
- Modify: `frontend/src/api/client.ts`（`Api` に 2 つ）
- Test: `backend/src/main/views.test.ts`

**Interfaces:**
- Consumes: Task 2 の `Manager.planUsage`、`Manager.contextUsage`、`usage.Plan`、`usage.Context`
- Produces:
  - `WindowView = { known: boolean; percent: number; resetsAt: string }`（`resetsAt` は RFC 3339、不明なら空）
  - `PlanUsageView = { known: boolean; fiveHour: WindowView; weekly: WindowView; takenAt: string }`
  - `ContextUsageView = { known: boolean; percent: number; tokens: number; maxTokens: number; high: boolean }`
  - 要求 `planUsage: Request<undefined, PlanUsageView>`、`contextUsage: Request<{ agentId: string }, ContextUsageView>`
  - `Api.planUsage(): Promise<PlanUsageView>`、`Api.contextUsage(agentId: string): Promise<ContextUsageView>`

- [ ] **Step 1: 失敗するテストを書く**

`views.test.ts` に `TestPlanUsageView`（`ok: false` → `known: false`、ほかはゼロ値と空文字）と、`TestContextUsageView`（`percent: 85` → `high: true`）。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd backend && hutch test src/main/views.test.ts`
Expected: FAIL

- [ ] **Step 3: views、schema、main の Service と rpc、画面の `Api` を足す**

`main/views.ts` に `planUsageView(p: Maybe<usage.Plan>): PlanUsageView` と `contextUsageView(c: Maybe<usage.Context>): ContextUsageView`。画面の `Api` の実装は、ほかの要求と同じく `frontend/src/api/electrobun.ts` で包む。

- [ ] **Step 4: 流して通ることを確かめる**

Run: `mise run test && mise run typecheck && mise run web-test`
Expected: PASS（`contract.ts` の型検査も通る）

- [ ] **Step 5: Commit**

```bash
git add backend/src frontend/src/api
git commit -m "feat: 使用率を RPC で出す"
```

### Task 4: サイドバーにプランの使用率を出す

**Files:**
- Create: `frontend/src/features/workspace/PlanUsage.tsx`、`PlanUsage.test.tsx`、`PlanUsage.stories.tsx`
- Create: `frontend/src/ui/Meter.tsx`、`Meter.test.tsx`
- Modify: `frontend/src/features/workspace/Sidebar.tsx`（設定の上に置く）
- Modify: `frontend/src/app/useAgentEvents.ts`（ターンの終わりで取り直す）

**Interfaces:**
- Consumes: Task 3 の `Api.planUsage`、`PlanUsageView`
- Produces: `PlanUsage(): JSX.Element | null`、クエリのキー `["plan-usage"]`、`Meter({ percent, high, label })`

- [ ] **Step 1: 失敗するテストを書く**

`PlanUsage.test.tsx`:
- `known: true`、5h 42% で `resetsAt` が今日の 18:00、週 63% で `resetsAt` が 12/29 → 2 段が出る。1 段目は `5h`、`42%`、`18:00 リセット`、2 段目は `週`、`63%`、`12/29 リセット`。どちらの段にも `role="meter"` と `aria-valuenow` の横棒がある。
- `weekly.known: false` → `5h` の段だけが出る。
- `resetsAt` が空 → リセットの文だけを出さない。
- `known: false` → 何も描かない。
- 要求が失敗する → 何も描かず、通知も出さない。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd frontend && npm test -- PlanUsage`
Expected: FAIL

- [ ] **Step 3: `PlanUsage` を書き、`Sidebar` に置く**

`useQuery({ queryKey: ["plan-usage"], queryFn: api.planUsage, refetchInterval: 300_000, refetchIntervalInBackground: false })`。横棒は `frontend/src/ui/Meter.tsx`（新しく作る。`Meter({ percent, high, label }: { percent: number; high: boolean; label: string })`、`role="meter"`）で描き、Task 5 でも使う。リセットの時刻は、手元の時刻で今日なら `HH:mm`、ほかの日なら `M/D`。`useAgentEvents` で `agentStatus` の `idle` を受けたら `["plan-usage"]` を無効化する。前の値が残っていて、`takenAt` が 5 分より古ければ、`title` に取った時刻を出す。

- [ ] **Step 4: 流して通ることを確かめる**

Run: `mise run web-test && mise run web-lint`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src
git commit -m "feat: サイドバーにプランの使用率を出す"
```

### Task 5: 右の欄をコンテキストと成果に作り直す

**Files:**
- Create: `frontend/src/features/conversation/SidePanel.tsx`、`SidePanel.test.tsx`、`SidePanel.stories.tsx`
- Create: `frontend/src/features/conversation/ContextList.tsx`、`useContextUsage.ts`
- Delete: `frontend/src/features/conversation/AgentsPanel.tsx`、`AgentsPanel.test.tsx`、`AgentsPanel.stories.tsx`、`agentNow.ts`、`agentNow.test.ts`
- Modify: `frontend/src/features/conversation/Outcomes.tsx`（行の名前の下にブランチ名）、`Outcomes.test.tsx`
- Modify: `frontend/src/app/Shell.tsx`、`frontend/src/app/useAgentEvents.ts`

**Interfaces:**
- Consumes: Task 3 の `Api.contextUsage`、`ContextUsageView`、Task 4 の `Meter`
- Produces: `SidePanel({ task, onOpen }: { task: TaskView; onOpen: (agent: AgentView) => void })`（`<aside aria-label="タスクの様子">`、幅 290px）、`useContextUsage(agentId: string)`（クエリのキー `["context-usage", agentId]`）

- [ ] **Step 1: 失敗するテストを書く**

`SidePanel.test.tsx`:
- 見出し「コンテキスト」の下に、`task.agents` の全員（オーケストレーターも、ブランチの無いエージェントも）が、ツリーの順に 1 行ずつ出る。各行に名前と `42%` と `Meter` がある。
- `high: true` の行の `Meter` に注意の色のクラスが付く。
- `known: false` の行は、名前だけを出し、割合と棒を出さない（`0%` を出さない）。
- 行の `title` が `84,000 / 200,000（自動圧縮の枠）`。
- `percent: 112` の行は `112%` を出し、`Meter` の `aria-valuenow` は 100。行を押すと `onOpen` がそのエージェントで呼ばれる。
- 見出し「成果」が下にあり、エージェントのカード（状態の文、許可・拒否のボタン）は無い。

`Outcomes.test.tsx`: 行の名前の下にブランチ名が出る。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd frontend && npm test -- SidePanel Outcomes`
Expected: FAIL

- [ ] **Step 3: `SidePanel` と `ContextList` を書き、`Shell` の `AgentsPanel` を置き換え、カードの部品を消す**

`useAgentEvents` で、そのエージェントの `agentStatus` が `idle` になったら `["context-usage", agentId]` を無効化する。右の欄を最初に開く条件は変えない。

- [ ] **Step 4: 流して通ることを確かめる**

Run: `mise run web-test && mise run web-lint && mise run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A frontend/src
git commit -m "feat: 右の欄をコンテキストと成果にする"
```

### Task 6: 「PR を作る」をエージェントへの依頼に変える（バックエンド）

**Files:**
- Modify: `backend/src/app/outcome/service.ts`
- Modify: `backend/src/app/outcome/outcometest/fake.ts`
- Modify: `backend/src/main/compose.ts`（`outcome.Service` に `sessions` を渡す）
- Modify: `backend/src/main/service.ts`、`backend/src/main/rpc.ts`、`backend/src/rpc/schema.ts`、`frontend/src/api/client.ts`、`frontend/src/api/electrobun.ts`
- Test: `backend/src/app/outcome/service.test.ts`

**Interfaces:**
- Consumes: Task 1 の見出し「PR の本文」、`Manager.deliver(id, ev, signal)`、`QueuedError`（`backend/src/app/session/errors.ts`）
- Produces:
  - `outcome.Deps` に `sessions: { deliver(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void> }` と `now: () => Date`
  - `Service.requestPullRequest(id: agent.ID, signal?): Promise<void>`（`createPullRequest` を置き換える）
  - 要求 `requestPullRequest: Request<{ agentId: string }, void>`（`createPullRequest` を消す）、`Api.requestPullRequest(agentId: string): Promise<void>`

- [ ] **Step 1: 失敗するテストを書く**

`service.test.ts` の `TestCreate*` を、次に書き換える。
- `TestRequestDeliversNotice`: 進んだコミットがあり、PR が無い → `deliver` に、`from === timeline.fromApp`、`role === timeline.roleUser`、本文が `PR を作ってください。本文は tsumugi:agent-rules スキルの「PR の本文」の決まりに従ってください。` の知らせが 1 回届く。push も `gh pr create` も呼ばない。
- `TestRequestTreatsQueuedAsSuccess`: `deliver` が `QueuedError` を投げる → 投げない。
- `TestRequestRefusesExisting`、`TestRequestRefusesNotHosted`、`TestRequestRefusesNoCommits`: 今の `TestCreate*` と同じ理由の `ConflictError`。
- `TestRequestPropagatesDeliverFailure`: `deliver` がほかのエラーを投げる → そのまま投げる。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd backend && hutch test src/app/outcome`
Expected: FAIL

- [ ] **Step 3: `requestPullRequest` を書き、`createPullRequest` と、使われなくなる `Git.push`、`Git.commitSubjects`、`GitHub.createPullRequest` を消す**

消す前に、ほかに使う場所が無いことを `grep` で確かめる（infra の実装とテストも、使われなくなった分だけ消す）。RPC と画面の `Api` の名前も `requestPullRequest` に改める。画面の `Outcomes.tsx` の呼び出しも名前だけ改める（「依頼済み」は Task 7）。

- [ ] **Step 4: 流して通ることを確かめる**

Run: `mise run test && mise run typecheck && mise run web-test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/src frontend/src/api
git commit -m "feat: PR を作るをエージェントへの依頼に変える"
```

### Task 7: 成果の行に「依頼済み」を出す（画面）

**Files:**
- Modify: `frontend/src/features/conversation/Outcomes.tsx`、`Outcomes.test.tsx`、`Outcomes.stories.tsx`

**Interfaces:**
- Consumes: Task 6 の `Api.requestPullRequest`

- [ ] **Step 1: 失敗するテストを書く**

`Outcomes.test.tsx`:
- 「PR を作る」を押す → `requestPullRequest` が 1 回呼ばれ、ボタンが「依頼済み」になって押せない。もう一度押しても呼ばれない。
- 「依頼済み」のあと、そのエージェントの `status` が `idle` になり、PR がまだ無い → 「PR を作る」がまた押せる。
- 「依頼済み」のあと PR が出る → PR の行が出て、ボタンは消える。

- [ ] **Step 2: 流して落ちることを確かめる**

Run: `cd frontend && npm test -- Outcomes`
Expected: FAIL

- [ ] **Step 3: `OutcomeRow` の作成の処理を `requestPullRequest` に置き換え、「依頼済み」を足す**

「依頼済み」は、最後の `requestPullRequest` が成功していて、そのあとエージェントの状態がまだ `idle` か `stopped` になっていないあいだ。依頼が成功したことを覚えておき、`agent.status` が `idle` か `stopped` になったら外す。

- [ ] **Step 4: 流して通ることを確かめる**

Run: `mise run web-test && mise run web-lint`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src
git commit -m "feat: PR の依頼済みを出す"
```

### Task 8: 設計書を今の形に合わせる

**Files:**
- Modify: `docs/design.md`（6.4 節の `Process` の境界、6.7 節の右の欄とサイドバー、6.8 節の「PR を作る」）

- [ ] **Step 1: 3 か所を書き換える**

6.7 節の右の欄の項は、カードの記述を消して、コンテキストと成果の出し方に置き換える。サイドバーの項に、プランの使用率の 2 段を足す。6.8 節の「『PR を作る』の動き」は、エージェントへの依頼と「依頼済み」の記述に置き換える。

- [ ] **Step 2: Commit**

```bash
git add docs/design.md
git commit -m "docs: 設計書を小物の直しに合わせる"
```
