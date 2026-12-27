# ハーネス段 4a: 呼び名の改名 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 役割の呼び名を、コード・保存データ・RPC・文書のどこでも「リード(lead)」と「エージェント(agent)」に揃える。

**Architecture:** 改名だけで、振る舞いは変えない。保存データの旧名は、ドメインの検証(`parseRole`・`parseMode`)と filestore の読み込みで受け付け、書くときは新名にする。RPC は画面と同時に出すので、新名だけにする。

**Tech Stack:** Bun、TypeScript、hutch test、React、Vitest(`bun run test`)、Oxlint、Oxfmt。

**Spec:** `docs/superpowers/specs/2026-12-27-org-harness-4-rename-design.md`

## Global Constraints

- 振る舞いを変えない。変えるのは名前・文字列・文書だけ。
- 役割を指す `orchestrator` は `lead`、`senior` は agent の側の名前にする。ローカル変数は、`import * as agent` を隠さない名前にする(例: `member`、`ag`、`agents`)。
- 「オーケストレーター」は「リード」、「シニア」は「エージェント」にする。
- 残す名前: `app/orchestration` と、そこから来る名前(`OrchestrationService`、`apporchestration`、`orchestrationtest`、`OrchestrationTimeline` など)。旧名を読むための文字列 `"orchestrator"`・`"orchestrated"` と、その説明のコメント。`docs/superpowers/` の既存の計画と spec(記録なので直さない)。
- 保存データ: 読むときは旧名と新名の両方、書くときは新名だけ。起動時の一括書き換えはしない。
- 方針ファイルの見出しは「## エージェント」だけを読む。「## シニア」は受け付けない。
- 各タスクの終わりに `mise run typecheck`・`mise run lint`・`mise run test`(画面を変えたタスクは `mise run web-test`・`mise run web-lint` も)を通し、`mise run format`・`mise run web-format` を掛けてからコミットする。コミットの末尾に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` を付ける。

## Review Focus

1. 前の版で保存した state(キー `orchestrator`、役割 `"orchestrator"`、モード `"orchestrated"`)を読んで、リード付きのタスクとして開けること → タスク 2 のテスト。
2. 旧名で読んだタスクを保存し直すと、新名だけで書かれること(`orchestrator` の文字列が残らない) → タスク 2 のテスト。
3. 古いタイムラインの送り手 `"orchestrator"` が、画面で「リード」と出ること → タスク 4 のテスト。
4. 「## シニア」だけの方針ファイルでは、エージェントの節が空になること(利用者の判断) → タスク 3 のテスト。
5. ソロの古いデータが、今までどおり起動時にリード付きへ移ること → 既存の migrateSolo と filestore のテストが通ること(タスク 1・2)。

---

### Task 1: バックエンドの識別子を改める

**Files:**
- Modify: `backend/src/domain/agent/agent.ts`、`backend/src/domain/task/{task,route,migrate,spawn,checkout,branch}.ts`、`backend/src/domain/timeline/{event,item}.ts`、`backend/src/domain/guard/*.ts`、`backend/src/domain/sandbox/sandbox.ts`、`backend/src/domain/workspace/policy.ts`、`backend/src/app/**`、`backend/src/infra/**`、`backend/src/main/**`(呼び出し元)
- Test: 上の各 `*.test.ts` と、テスト用の helpers(`orchestrationtest` など)

**Interfaces:**
- Produces(名前の対応。以後のタスクはこの名前を使う):
  - `agent.Role = "agent" | "lead"`、`agent.roleLead: Role = "lead"`、`agent.isLead(r: Role): boolean`、`agent.newLead(id, taskDir)`、`agent.legacyLeadName(): Name`
  - `agent.parseRole(raw)`: `""`→`roleAgent`、`"agent"`→`roleAgent`、`"lead"`→`roleLead`、`"orchestrator"`→`roleLead`(前の版の保存データ)
  - `task.Mode = "solo" | "lead"`、`task.modeLead`、`task.hasLead(m: Mode)`、`task.parseMode(raw)`: `"orchestrated"` も `modeLead` として受け付ける
  - `Task.lead: Maybe<agent.Agent>`、`TaskInit.lead`、`Task.hasLead()`、`Task.leadIfAny()`、`Task.isLead(id)`、`Task.requireLead(caller)`、`Task.requireAgent(caller)`(旧 `requireSenior`)、`task.createWithLead(...)`(旧 `createOrchestrated`)
  - `route.requireLead`、`route.requireAgent`
  - `timeline.fromLead = "lead"`、`timeline.fromLegacyLead = "orchestrator"`、`item.buildLead(...)`
  - テストの helpers: `orchestratedTask`→`leadTask`、`newOrchestratedTask`→`newLeadTask`、`orchestratorOf`→`leadOf`、`unbranchedSenior`→`unbranchedAgent`、`seniorUndecided`→`agentUndecided`、`pendingSenior`→`pendingAgent`、`sbSenior*`→`sbAgent*`
  - そのほか(`noOrchestrator`、`reasonSeniorReadOnly`、`seniorWorktrees`、`forSenior`、`toOrchestrator`、テストの describe 名など)は、上の決まりで実装者が名付ける
- この段では filestore の保存のキー(`orchestrator`)は変えない。`TaskRow` の項目名もタスク 2 で変える。

- [ ] **Step 1: 失敗するテストを書く**

`backend/src/domain/agent/agent.test.ts`:
```ts
test("parseRole は lead と前の名前 orchestrator をリードにする", () => {
  expect(agent.parseRole("lead")).toBe(agent.roleLead);
  expect(agent.parseRole("orchestrator")).toBe(agent.roleLead);
});
```
`backend/src/domain/task/task.test.ts`(既存の parseMode のテストを置き換える):
```ts
test("parseMode は solo と lead を受け付け、前の名前 orchestrated を lead にする", () => {
  expect(task.parseMode("solo")).toBe(task.modeSolo);
  expect(task.parseMode("lead")).toBe(task.modeLead);
  expect(task.parseMode("orchestrated")).toBe(task.modeLead);
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd backend && hutch test src/domain/agent/agent.test.ts src/domain/task/task.test.ts`
Expected: FAIL(`roleLead`・`modeLead` が無い)

- [ ] **Step 3: 上の対応どおりに改名する**

型検査が通るまで、呼び出し元とテストを全部改める。LSP の rename か、ファイルを見ながらの置き換えで行う(`orchestration` を巻き込まないこと)。

- [ ] **Step 4: 確かめる**

Run: `mise run typecheck && mise run lint && mise run test`
Expected: すべて PASS
Run: `git grep -n -E 'Orchestrator|orchestrator[A-Z]|Senior|senior' -- backend/src ':!backend/src/app/orchestration/orchestrationtest'`
Expected: filestore の保存のキーと `TaskRow`(タスク 2 で直す)、旧名を読むための文字列とそのコメントだけが残る

- [ ] **Step 5: コミット**

```bash
git add backend && git commit -m "refactor: バックエンドの識別子の orchestrator を lead に、senior を agent の側の名前に改める"
```

### Task 2: 保存データを新しい名前で書き、前の名前も読む

**Files:**
- Modify: `backend/src/infra/filestore/task.ts`
- Test: `backend/src/infra/filestore/task.test.ts`

**Interfaces:**
- Consumes: タスク 1 の `agent.roleLead`、`task.modeLead`、`Task.lead`
- Produces: `TaskRow.lead: AgentRow | undefined`。書くときのキーは `"lead"`、役割は `"lead"`、モードは `"lead"`

- [ ] **Step 1: 失敗するテストを書く**

`task.test.ts` に 2 つ:
- `"前の版の state(orchestrator のキー、役割、orchestrated)を読むとリード付きのタスクになる"`: キー `orchestrator` に `role: "orchestrator"` の行を持ち、`mode: "orchestrated"` の JSON を `decodeTaskRow` から domain に戻し、`t.hasLead()` が true、`t.leadIfAny()` が `ok: true` でその id を持つことを確かめる。
- `"読んだタスクを保存し直すと新しい名前だけで書く"`: 上のタスクを書き出した JSON の文字列に `"orchestrator"` と `"orchestrated"` が含まれず、`lead` のキーに `role: "lead"` が入り、`mode` が `"lead"` であることを確かめる。

- [ ] **Step 2: 失敗を確かめる**

Run: `cd backend && hutch test src/infra/filestore/task.test.ts`
Expected: 2 つめが FAIL(`orchestrator` のキーで書いている)

- [ ] **Step 3: 実装する**

`decodeTaskRow` は `lead` を読み、無ければ(`undefined` か `null`)`orchestrator` を読む。`encode` は `lead` のキーで書く。役割とモードはタスク 1 の `parseRole`・`parseMode` が旧名を受けるので、ここでは文字列を変えない。

- [ ] **Step 4: 確かめる**

Run: `mise run typecheck && mise run lint && mise run test`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend && git commit -m "feat: 保存データのリードを lead の名前で書き、前の名前 orchestrator も読む"
```

### Task 3: バックエンドの文言とプロンプトの呼び名を改める

**Files:**
- Modify: `backend/src/**`(コメント、エラー文、道具の説明)、`backend/src/infra/plugin/files/skills/**/SKILL.md`、`backend/src/domain/workspace/policy.ts`、`backend/src/app/orchestration/handoff.ts`、`backend/src/rpc/views.ts` のコメント
- Test: `backend/src/domain/workspace/policy.test.ts` と、文言を確かめている既存のテスト

**Interfaces:**
- Produces: 方針の見出しは `"## リード"` と `"## エージェント"`。`strictTemplate` の「## シニア」の節を「## エージェント」にし、本文の「シニア」も「エージェント」にする

- [ ] **Step 1: 失敗するテストを書く**

`policy.test.ts`:
```ts
test("エージェントの節は「## エージェント」から読む", () => {
  const file = { ok: true, value: "## リード\nL\n## エージェント\nA\n" } as const;
  expect(section(file, agent.roleAgent)).toBe("A");
});
test("「## シニア」の見出しは読まない", () => {
  const file = { ok: true, value: "## シニア\nA\n" } as const;
  expect(section(file, agent.roleAgent)).toBe("");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd backend && hutch test src/domain/workspace/policy.test.ts`
Expected: 1 つめが FAIL

- [ ] **Step 3: 改める**

「オーケストレーター」を「リード」、「シニア」を「エージェント」に改める。文の意味が通るように助詞を直すのはよいが、文言の洗い直し(4b)はしない。エージェントとリードの両方を指していた「エージェント」は、紛れるところだけ「リードとエージェント」にする。

- [ ] **Step 4: 確かめる**

Run: `mise run typecheck && mise run lint && mise run test`
Expected: PASS
Run: `git grep -n -E 'シニア|オーケストレーター' -- backend`
Expected: 出ない(`backend/scripts/claude-smoke.ts` はタスク 5 で直すので、そこだけ残ってよい)

- [ ] **Step 5: コミット**

```bash
git add backend && git commit -m "refactor: バックエンドの文言とプロンプトで、オーケストレーターをリード、シニアをエージェントと呼ぶ"
```

### Task 4: 画面を新しい名前に改める

**Files:**
- Modify: `frontend/src/features/workspace/{agentStatus,Sidebar,lastSeen}.ts(x)`、`frontend/src/features/conversation/{ConversationHeader,ConversationPane,SidePanel}.tsx`、`frontend/src/ui/{StatusGlyph,Message}.tsx`、`frontend/src/theme/{index.css,Tokens.stories.tsx}`、`frontend/src/testing/samples.ts`、そのほかの `*.test.tsx`・`*.stories.tsx`
- Test: `frontend/src/features/workspace/agentStatus.test.ts`

**Interfaces:**
- Consumes: RPC の `AgentView.role` は `"agent" | "lead"`(タスク 1 から)
- Produces: `leadLabel = "リード"`、`LeadGlyph`、`leadColors`、CSS の `--color-lead`(`bg-lead`・`text-lead`)、Message の tone `"lead"`、samples の `sampleLead`・`sampleLeadTask`・`sampleLeadTimeline`。`leadNames = ["lead", "orchestrator"]` は残す(古い記録の送り手)

- [ ] **Step 1: 失敗するテストを書く**

```ts
test("リードの表示はリード", () => {
  expect(agentLabel({ ...sampleLead, role: "lead" })).toBe("リード");
  expect(displayName("lead")).toBe("リード");
  expect(displayName("orchestrator")).toBe("リード");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `cd frontend && bun run test src/features/workspace/agentStatus.test.ts`
Expected: FAIL

- [ ] **Step 3: 改める**

`role === "orchestrator"` を `role === "lead"` に、上の Produces の名前に改める。画面の「オーケストレーター」と「シニア」も「リード」と「エージェント」にする。

- [ ] **Step 4: 確かめる**

Run: `mise run web-test && mise run web-lint && (cd frontend && bunx tsc --noEmit)`
Expected: PASS
Run: `git grep -n -i -E 'orchestrator|シニア|オーケストレーター|senior' -- frontend/src`
Expected: `leadNames` の `"orchestrator"` とそのコメントだけ

- [ ] **Step 5: コミット**

```bash
git add frontend && git commit -m "refactor: 画面のオーケストレーターをリードに改める"
```

### Task 5: 文書を新しい呼び名に直す

**Files:**
- Modify: `docs/design.md`、`.claude/rules/*.md`、`README.md`、`CLAUDE.md`、`backend/scripts/claude-smoke.ts`

- [ ] **Step 1: 改める**

`docs/design.md` は、段 1〜3 とサンドボックスのあとの形(ソロが無くリードがいる、リードが自分の worktree を直す、spec の承認、方針、サンドボックス)に合わせて、呼び名と、呼び名に伴う説明を直す。識別子の名前を書いているところはタスク 1〜4 の名前にする。claude-smoke はログとコメントの呼び名だけ直す。

- [ ] **Step 2: 確かめる**

Run: `git grep -n -i -E 'orchestrator|オーケストレーター|シニア|senior' -- ':!docs/superpowers' ':!**/node_modules/**'`
Expected: Global Constraints の「残す名前」だけ
Run: `mise run typecheck && mise run lint`
Expected: PASS

- [ ] **Step 3: コミット**

```bash
git add docs .claude README.md CLAUDE.md backend/scripts && git commit -m "docs: 設計書・rules・README をリードとエージェントの呼び名に直す"
```
