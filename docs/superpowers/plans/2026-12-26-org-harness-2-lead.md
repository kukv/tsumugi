# ハーネス段 2: リード 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ソロを無くしてタスクには必ずリードを置き、リードが自分の worktree で調べて直せるようにする(シニアの worktree は読むだけ)。

**Architecture:** 内部の「オーケストレーター」(`roleOrchestrator`、`Task.orchestrator` など)の型と識別子はそのまま使い、役割の中身と名前(`lead`)、縛り、指示を改める。リードが編集できる worktree は、どのシニアにも渡していないチェックアウトで、タスクの状態によって変わる。そのため、リードのガードの範囲はフックが呼ばれるたびに今のタスクから引く。今あるソロのタスクは、起動のときに昇格と同じ形でリード付きに移し、引き継ぎを溜めておく(リードは次に送ったときに起動する)。

**Tech Stack:** Bun、TypeScript(`hutch test`)、Claude Agent SDK のフック、React(Vitest)。

**Spec:** `docs/superpowers/specs/2026-12-26-org-harness-design.md` の 4.2、4.5、4.8 と 5 節の段 2

## Global Constraints

- リードの `permissionMode` は渡さない(空)。`allowedTools` と、`Edit`・`Write`・`NotebookEdit`・`--output` の `disallowedTools` を外す。`EnterWorktree` と `ExitWorktree` はエージェントと同じく使わせない。
- リードが編集できるのは「リードの worktree」だけ。リードの worktree は、タスクのチェックアウトのうち、どのシニアにも渡していないもの。タスクのディレクトリの直下(worktree の外)も編集できない。
- シニアの worktree は、リードが読むのはよいが、書くのは拒否する(Edit、Write、`git -C <名前> commit`、`sed -i` など)。読み取りかどうかの判定は文字列による最善努力でよい。
- 宛先の名前は `orchestrator` から `lead` に改める。段 2 のあいだは、`orchestrator` 宛ても受け付ける。
- 1 タスクのシニアは 5 体まで(`maxAgents`。リードは数えない)。
- 今あるソロのタスクは、起動のときにリード付きに移す。起動はしない。元のエージェントはシニアになる。
- 内部の識別子(`roleOrchestrator`、`isOrchestrator`、`orchestratorIfAny`、`requireOrchestrator`、ファイル名 `orchestration/`)は改名しない(段 4 の文言の洗い直しで扱うかを決める)。画面の「オーケストレーター」という表示も段 4 で直す。
- `docs/design.md` は段 4 で書き換える。この段では触らない。
- コメント、道具の説明、エラー文は日本語。不在は `undefined` で返さない。

## Review Focus

1. **リードがシニアに渡した worktree を編集する**: `ws_spawn` で渡した直後から、そのチェックアウトへの Edit を拒否する(範囲は起動のときではなく、呼ばれたときのタスクで決まる)。→ Task 5 の `TestLeadScopeFollowsSpawn`
2. **リードが編集した worktree を ws_spawn がシニアに渡す**: ブランチを切ったか、未コミットの変更があるチェックアウトは渡さず、`<名前>-2` を新しく作る。→ Task 2 の `TestSpawnSkipsTouchedCheckout`
3. **相対パスでシニアの worktree に書く**: タスクのディレクトリから `sed -i s/a/b/ aurora-2/x.ts` や `echo x > aurora-2/y` を流すと拒否し、`cat aurora-2/x.ts` と `git -C aurora-2 diff` は通す。→ Task 4 の `TestLeadBashSenior*`
4. **移したソロのタスクで、利用者が最初に送る**: リードが起動し、先に引き継ぎ、続けて利用者の文が届く。元のエージェントには知らせが溜まる。→ Task 6 の `TestMigrateSoloQueuesHandoff`
5. **リードがブランチを切ったチェックアウトのまま、タスクを閉じる**: 未 push のコミットがあれば閉じずに止まり、閉じたら取り込み済みのブランチを消す。→ Task 1 の `TestCloseLeadBranch*`

---

### Task 1: チェックアウトにリードのブランチを持たせる(domain/task、filestore、閉じる処理)

**Files:**
- Modify: `backend/src/domain/task/checkout.ts`、`backend/src/domain/task/task.ts`、`backend/src/domain/task/branch.ts`
- Modify: `backend/src/infra/filestore/task.ts`(`CheckoutRow.branch`。空なら書かない。無ければ空として読む)
- Modify: `backend/src/app/task/service.ts`(`dismantle` でチェックアウトのブランチも消す)
- Test: `backend/src/domain/task/checkout.test.ts`、`backend/src/domain/task/task.test.ts`、`backend/src/infra/filestore/task.test.ts`、`backend/src/app/task/service.test.ts`

**Interfaces:**
- Produces:
  - `Checkout.branch: branch.Name`(リードが切ったブランチ。ゼロ値は detached。`planCheckouts`・`planAdded` はゼロ値で作る)
  - `Task.leadCheckouts(): readonly Checkout[]`(どのエージェントも使っていないチェックアウトを checkouts の順に)
  - `Task.seniorWorktrees(): readonly fspath.Abs[]`(エージェントの worktree を agents の順に)
  - `Task.giveCheckoutBranch(name: agent.Name, b: branch.Name): Task`(チェックアウトの名前で引く。無ければ `NotFoundError`、シニアが使っていれば `ConflictError`、もうブランチがあれば `ConflictError`)

- [ ] **Step 1: 失敗するテストを書く**
  - `TestLeadCheckouts`: チェックアウト `aurora`・`nimbus` のうち `aurora` をエージェントが使っていれば `[nimbus]`。
  - `TestGiveCheckoutBranch`: `nimbus` に `fix-login` を渡すと、そのチェックアウトの `branch` だけが変わる。使われている `aurora` には `ConflictError`、無い名前には `NotFoundError`、2 回目は `ConflictError`。
  - `TestWorktreesCheckoutBranch`: `worktrees()` の、使われていないチェックアウトの `branch` がチェックアウトの `branch` になる(今はゼロ値で固定)。
  - filestore: `branch` があるチェックアウトを書いて読み戻すと同じ。`branch` の無い古い行は、ゼロ値で読める。
  - `TestCloseLeadBranchUnpushed`: ブランチのあるチェックアウトの worktree が無く、ブランチに未 push のコミットがあれば、`checkClose` がそれを返す(今のエージェントと同じく `branchDirtiness` で数える)。
  - `TestCloseLeadBranchDeletes`: 閉じると、チェックアウトのブランチにも `deleteBranchIfMerged(repoDir, branch, base)` を呼ぶ。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/domain/task src/infra/filestore src/app/task/service.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**(`worktrees()` と `dismantle` は、エージェントとチェックアウトのブランチを同じ扱いにする)

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: チェックアウトにリードのブランチを持たせる`

---

### Task 2: リードの ws_branch と、触ったチェックアウトを渡さない ws_spawn(app/task、app/orchestration)

**Files:**
- Modify: `backend/src/app/task/branch.ts`(`cutLeadBranch` を足す)、`backend/src/app/task/service.ts`(窓口、`mu` の中で呼ぶ)
- Modify: `backend/src/domain/task/spawn.ts`(`planSpawn` に `touched` を足す)、`backend/src/app/task/spawn.ts`
- Modify: `backend/src/app/orchestration/tools.ts`、`backend/src/app/orchestration/service.ts`
- Test: `backend/src/app/task/branch.test.ts`、`backend/src/domain/task/spawn.test.ts`、`backend/src/app/task/spawn.test.ts`、`backend/src/app/orchestration/tools.test.ts`、`backend/src/app/orchestration/service.test.ts`

**Interfaces:**
- Consumes: `Checkout.branch`、`Task.giveCheckoutBranch`(Task 1)
- Produces:
  - `task.Service.cutLeadBranch(id: task.ID, worktree: agent.Name, proposed: branch.Name, signal?): Promise<branch.Name>`
  - `Spawner.cutLeadBranch` に同じ形
  - `WsHandlers.branch(caller: agent.ID, name: branch.Name, worktree: agent.Name, signal?)`(エージェントは `worktree` を渡さない。リードは必ず渡す)。`agent.Name` にゼロ値が無ければ `Maybe<agent.Name>` にする
  - `planSpawn(t: Task, c: Checkout, b: branch.Name, touched: boolean): SpawnPlan`

- [ ] **Step 1: 失敗するテストを書く**
  - `TestCutLeadBranch`: リードの `nimbus` に `fix-login` を切ると、worktree で `switchCreate(worktree, fix-login)` を呼び、チェックアウトの `branch` とタスクのブランチ名(まだ無ければ)が `fix-login` になり、`TaskChanged` が出る。タスクのブランチ名が無いときは、今の `cutBranch` と同じく、全リポで名前が空いているかを確かめる。保存に失敗したら、切ったブランチを消し、worktree を detached に戻す(今の `cutBranch` の巻き戻しと同じ)。
  - `TestCutLeadBranchSenior`: シニアの worktree の名前を渡すと `ConflictError`。
  - `TestSpawnSkipsTouchedCheckout`(domain): `touched` なら、使われていないチェックアウトでも `<名前>-2` の新しい worktree を作る計画になる。
  - `TestSpawnSkipsTouchedCheckout`(app): チェックアウトに `branch` があるか、`git.dirtiness(c.worktree)` が clean でなければ `touched` で計画する。どちらも無ければ今どおりチェックアウトを渡す。
  - tools: リードの `ws_branch` は `name` と `worktree` が必須(`worktree` の説明: 「ブランチを切る worktree の名前(タスクのディレクトリの下のフォルダ名)」)。エージェントの `ws_branch` は今のまま(`worktree` を出さない)。`TestToolsByRole` のリードに `ws_branch` を足す。
  - service: リードの `branch` は `spawner.cutLeadBranch`、エージェントは今どおり `cutBranch` を呼ぶ。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/app/task src/domain/task src/app/orchestration` Expected: FAIL

- [ ] **Step 3: 実装する**(`touched` の判定に git を使うのは app。決まり自体は domain の `planSpawn`)

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: リードが自分の worktree にブランチを切り、触った worktree をシニアに渡さない`

---

### Task 3: 名前を lead に改める(domain/agent、domain/task、timeline、画面の表示名の判定)

**Files:**
- Modify: `backend/src/domain/agent/agent.ts`(`orchestratorName()` の値を `lead` に。名前の関数は `leadName()` に改め、`legacyOrchestratorName()` を足す)
- Modify: `backend/src/domain/timeline/event.ts`(`fromOrchestrator` の値を `lead` に)、`backend/src/domain/timeline/item.ts`(209 行の判定で、古い記録の `orchestrator` も同じに扱う)
- Modify: `backend/src/domain/task/route.ts`、`backend/src/domain/task/checkout.ts`
- Modify: `frontend/src/features/workspace/agentStatus.ts`(リードの名前を `lead` に。古い `orchestrator` も同じ表示)
- Test: 各 `*.test.ts`、`frontend/src/features/workspace/agentStatus.test.ts`(無ければ足す)

**Interfaces:**
- Produces: `agent.leadName(): Name`(`lead`)、`agent.isLeadName(n: Name): boolean`(`lead` か `orchestrator`)

- [ ] **Step 1: 失敗するテストを書く**
  - `TestRecipient`: シニアが `lead` 宛てに送るとリードに届く。`orchestrator` 宛ても同じ。それ以外は `ValidationError`「エージェントが送れる宛先は lead だけです」。リードが `lead` か `orchestrator` に送ると「自分には送れません」。
  - `TestPlanCheckouts`: リポ名が `lead` でも `orchestrator` でも、`<親フォルダ名>-<名前>` にする。
  - filestore で読み直したリードの名前が `lead` になる(`newOrchestrator` が名前を決めるので、保存の形は変えない)。
  - item: `from` が `orchestrator` の古い記録も、`lead` の新しい記録も、今と同じ扱いになる。
  - 画面: 名前 `lead` と `orchestrator` のどちらも、今の表示名(`orchestratorLabel`)になる。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `mise run test && mise run web-test` Expected: FAIL

- [ ] **Step 3: 実装する**(`ws_msg` の説明の宛先も `lead` にする。`tools.ts` の文を直す)

- [ ] **Step 4: `mise run test && mise run typecheck && mise run web-test` が通る**

- [ ] **Step 5: コミット** `feat: リードの名前を lead にし、orchestrator 宛ても受け付ける`

---

### Task 4: リードのガードの判定(domain/guard)

**Files:**
- Create: `backend/src/domain/guard/lead.ts`(入口 `guard.ts` から出す)
- Test: `backend/src/domain/guard/lead.test.ts`

**Interfaces:**
- Produces:
  - `type LeadScope = { readonly taskDir: string; readonly own: readonly { readonly dir: string; readonly detached: boolean }[]; readonly seniors: readonly string[] }`(パスはどれも絶対パスの文字列。名前は `taskDir` から見た相対で、判定の中で `dir` の最後の要素を使う)
  - `decideLead(r: Request, s: LeadScope, resolve: (p: string) => string): Decision`(`Request.detached` は使わない。worktree ごとの `detached` を `own` が持つ)

- [ ] **Step 1: 失敗するテストを書く**(Mac の書き方と Windows の書き方の両方。今の `guard.test.ts` の作りに合わせる)
  - 編集: `own` の中のファイルは通す。`own` が `detached` なら、今の `reasonNoBranch` と同じ趣旨で「ws_branch に worktree の名前を渡して」と伝えて拒否する。シニアの worktree、タスクのディレクトリの直下、タスクの外は「リードの worktree の外のファイルは編集できません」で拒否する。シンボリックリンクで外へ出るパスも拒否する(今の `decideEdit` と同じ解き方)。
  - Bash の共通: `git worktree` とブランチの切り替えは `reasonBranch` で拒否する。PowerShell は拒否する。
  - `TestLeadBashCommitDetached`: `git -C nimbus commit -m x` は、`nimbus` が `detached` なら拒否する。ブランチがあれば通す。
  - `TestLeadBashSeniorRead`: `cat aurora-2/x.ts`、`ls aurora-2`、`git -C aurora-2 diff`、`git -C aurora-2 log --oneline`、`grep -r foo <taskDir>/aurora-2` は通す。
  - `TestLeadBashSeniorWrite`: `sed -i s/a/b/ aurora-2/x.ts`、`echo x > aurora-2/y`、`git -C aurora-2 commit -m x`、`git -C aurora-2 push`、`rm aurora-2/x`、`cp a <taskDir>/aurora-2/b`、`cd aurora-2 && git commit -m x` は「シニアの worktree は読むだけにしてください」で拒否する。
  - リードの worktree だけを指すコマンド(`npm test --prefix nimbus`、`git -C nimbus status`)は通す。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/domain/guard` Expected: FAIL

- [ ] **Step 3: 実装する**

読み取りの判定は、コマンドを今の区切り方(`segmentSeparators`)で分けた各部分のうち、シニアの worktree を指す部分(絶対パス、`<名前>/` か `<名前>` だけの語、`-C <名前>`、`cd <名前>` のあとの部分)ごとに見る。その部分に `>` か `>>` があれば拒否。先頭のコマンドが読むだけの一覧(`cat`、`head`、`tail`、`less`、`ls`、`wc`、`grep`、`rg`、`diff`、`stat`、`file`、`find`(`-delete`・`-exec`・`-execdir`・`-ok` を含まないとき)、`git` の `status`・`diff`・`log`・`show`・`blame`・`ls-files`・`rev-parse`・`grep`)に無ければ拒否。

- [ ] **Step 4: `cd backend && hutch test src/domain/guard && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: リードのガードの判定を足す`

---

### Task 5: リードを起動する指定とフック(app/session/cli、infra/agent、main/spec)

**Files:**
- Modify: `backend/src/app/session/cli.ts`(`GuardScope` をエージェントとリードの 2 つに分ける)
- Modify: `backend/src/infra/agent/guard.ts`(`checkTool` がリードの範囲を引いて `decideLead` を呼ぶ)、`backend/src/infra/agent/claude/hook.ts`、`backend/src/infra/agent/claude/adapter.ts`
- Modify: `backend/src/main/spec.ts`(リードの指定、`SpecDeps` にタスクの引き方)、`backend/src/main/compose.ts`
- Test: `backend/src/infra/agent/guard.test.ts`、`backend/src/infra/agent/claude/hook.test.ts`、`backend/src/infra/agent/claude/adapter.test.ts`、`backend/src/main/spec.test.ts`

**Interfaces:**
- Consumes: `decideLead`、`LeadScope`(Task 4)、`Task.leadCheckouts`、`Task.seniorWorktrees`(Task 1)
- Produces:
  - `type GuardScope = AgentGuard | LeadGuard`。`AgentGuard = { readonly kind: "agent"; readonly worktree: fspath.Abs; readonly taskDir: fspath.Abs }`、`LeadGuard = { readonly kind: "lead"; readonly taskDir: fspath.Abs; readonly current: (signal?: AbortSignal) => Promise<LeadWorktrees> }`、`LeadWorktrees = { readonly own: readonly fspath.Abs[]; readonly seniors: readonly fspath.Abs[] }`。区分の述語 `isLeadGuard` を同じモジュールに置く
  - `SpecDeps.tasks: { find(id: task.ID, signal?: AbortSignal): Promise<task.Task> }`

- [ ] **Step 1: 失敗するテストを書く**
  - `TestLeadScopeFollowsSpawn`(infra/agent/guard): `current` が 1 回目は `own: [nimbus]`、2 回目は `own: []、seniors: [nimbus]` を返すとき、同じ Edit が 1 回目は通り、2 回目は拒否される(呼ばれるたびに引く)。
  - `current` が投げたら拒否(`reasonFailed`)。`own` の各 worktree の `detached` は、今の `detached()` で引く。
  - hook: リードにもフックを付ける(`guardHooks` は範囲があれば付ける)。matcher は今のまま。`PreSkillShellCommand` も同じ。
  - adapter: リードでも `EnterWorktree` と `ExitWorktree` を `disallowedTools` に足す。
  - spec: リードの指定は `cwd` がタスクのディレクトリ、`permissionMode` が空、`allowedTools` と `disallowedTools` が空、`guard` が `kind: "lead"`。`current` はタスクを引き直して `leadCheckouts()` の worktree と `seniorWorktrees()` を返す。エージェントの指定は `kind: "agent"` のほかは今のまま。
  - 消すもの: `orchestratorDisallowed`、`orchestratorAllowed`、`orchestratorTools`、`worktreeNames` と、そのテスト。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `mise run test` Expected: FAIL

- [ ] **Step 3: 実装する**

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: リードに自分の worktree の編集を許し、ガードで範囲を縛る`

---

### Task 6: ソロを無くし、今あるソロのタスクを移す(app/task、app/orchestration、main、rpc、画面)

**Files:**
- Modify: `backend/src/app/task/service.ts`(`create` はリポの数に関わらずリード付き。`createSolo` を使わない。`migrateSolo` を足す)
- Delete: `backend/src/app/task/promote.ts` の昇格のユースケース(`add.ts` が使う `requireVacant`・`addAdded`・`removeAdded` は `add.ts` に移す)と、そのテスト
- Modify: `backend/src/domain/task/task.ts`(`createSolo` を消す。`promote` は移すために残し、名前と説明を「ソロをリード付きに移す」に改める)
- Modify: `backend/src/app/orchestration/handoff.ts`、`backend/src/app/orchestration/service.ts`(`queueHandoff` を足す)
- Modify: `backend/src/main/service.ts`(`promoteTask` を消す)、`backend/src/main/rpc.ts`、`backend/src/rpc/schema.ts`(`promoteTask`、`PromoteTaskInput`、`PromoteResultView` を消す)、`backend/src/rpc/views.ts` と `backend/src/main/views.ts`(`solo` を消す)、`backend/src/main/compose.ts`(起動のときに移す)
- Modify: `frontend/src/app/Shell.tsx`、`frontend/src/features/task/TaskMenu.tsx`、`frontend/src/features/conversation/ConversationHeader.tsx`、`frontend/src/testing/samples.ts`、`frontend/src/api/client.ts`
- Delete: `frontend/src/features/task/PromoteTaskDialog.tsx` とその test・stories
- Test: `backend/src/app/task/service.test.ts`、`backend/src/app/orchestration/handoff.test.ts`、`backend/src/main/*.test.ts`、画面の該当テスト

**Interfaces:**
- Consumes: `agent.leadName`(Task 3)
- Produces:
  - `task.Service.migrateSolo(signal?): Promise<task.Task[]>`(ソロのタスクをそれぞれ、新しいリードを付け、チェックアウトは元のエージェントの worktree だけにして保存し、`TaskChanged` を出す。移したタスクを返す。ソロが無ければ `[]`)
  - `orchestration.Service.queueHandoff(t: task.Task, signal?): Promise<void>`(元のエージェントへの知らせと、リードへの引き継ぎを `enqueue` で溜める。起動しない)

- [ ] **Step 1: 失敗するテストを書く**
  - `TestCreateOneRepo`: リポが 1 つでも、リード付きでチェックアウトが 1 つ、シニアはいない。
  - `TestMigrateSolo`: ソロのタスク 1 つとリード付きのタスク 1 つがあると、ソロの方だけがリード付きになり、元のエージェントは `agents` に残り、チェックアウトはその worktree 1 つ。2 回呼んでも 2 回目は `[]`。
  - `TestMigrateSoloQueuesHandoff`: `queueHandoff` は、元のエージェントへの知らせとリードへの引き継ぎ(今の `noticeText`・`handoffText` の文。宛先の名前は `lead`)を `enqueue` し、`deliver` と `send` は呼ばない。
  - main: 起動のときに `migrateSolo` を呼び、移したタスクごとに `queueHandoff` を呼ぶ。失敗しても起動は止めず、警告に入れる(今の `importOnce` の扱いと同じ)。
  - 画面: タスクのメニューに「エージェントを追加」が出ない。会話の見出しの相手の判定と右の欄の既定(`panelShown`)は、ソロの分岐を消す(右の欄は既定で開く)。
  - 消した API(`promoteTask`)を呼ぶテストは消す。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `mise run test && mise run web-test` Expected: FAIL

- [ ] **Step 3: 実装する**(`main/service.ts` の `createTask` の最初の文の宛先は、いつもリード)

- [ ] **Step 4: `mise run test && mise run typecheck && mise run lint && mise run web-test && mise run web-lint` が通る**

- [ ] **Step 5: コミット** `feat: ソロを無くし、今あるソロのタスクをリード付きに移す`

---

### Task 7: リードとシニアの指示とスキル(main/spec、プラグイン)

**Files:**
- Move: `backend/src/infra/plugin/files/skills/orchestrator/SKILL.md` → `backend/src/infra/plugin/files/skills/lead/SKILL.md`(`name: lead`)、`backend/src/infra/plugin/plugin.ts`
- Modify: `backend/src/infra/plugin/files/skills/agent-rules/SKILL.md`
- Modify: `backend/src/main/spec.ts`(`orchestratorPrompt` → リードの指示、`rolePrompt`)
- Test: `backend/src/main/spec.test.ts`、`backend/src/infra/plugin/plugin.test.ts`

- [ ] **Step 1: 失敗するテストを書く**
  - リードの役割の指示: 「リード」と名乗り、`tsumugi:lead` スキルを使うよう伝える。リポの一覧と `ws_add` の案内は今のまま。
  - シニアの役割の指示: 報告と質問の宛先が `lead`。ソロの分岐(`t.isOrchestrated()`)を消す。
  - plugin: 入れるファイルが `skills/lead/SKILL.md` と `skills/agent-rules/SKILL.md`。前の `skills/orchestrator/SKILL.md` は残らない(今の manifest の片づけで消えることを確かめる)。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/main/spec.test.ts src/infra/plugin` Expected: FAIL

- [ ] **Step 3: 文面を直す**
  - `lead/SKILL.md` の「役割」: 依頼を受けて仕事を分け、誰に任せるかを決める。調べることと小さな修正は自分でする。直してよいのはリードの worktree(シニアに渡していないもの)だけで、シニアの worktree は読むだけ。直す前に `ws_branch` に名前と worktree を渡してブランチを切る。
  - 自分でやる範囲の既定(spec 4.2 の雛形のまま): 「リポが 1 つで、ほかに関わるリポが無ければ、自分で最後まで進めてよい。それ以外で、直しながら何度も試す作業や、複数のファイルにまたがる変更はシニアに任せる」。
  - 任せる前に: 自分が直した worktree の変更は、コミットして PR にするか捨ててから任せる(`ws_spawn` は触った worktree を渡さず、新しい worktree を作る)。
  - 「使える道具」から、読むだけのコマンドの縛りと、確認が出るという注意(`git -C` で確認が出る、`gh` で確認が出る)を、今の権限に合わせて直す。
  - 宛先の名前を `lead` にする。`orchestrator` という語を、役割の呼び名として残さない。
  - `agent-rules/SKILL.md`: 報告の宛先を `lead` に。
  - ソロから引き継いだときの節: 「アプリの更新でソロのタスクにリードが付いた」場合も同じ引き継ぎが届くことを書く。

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `docs: リードとシニアの指示とスキルを新しい役割に合わせる`

---

### Task 8: 実機で確かめる

- [ ] **Step 1:** `backend/scripts/claude-smoke.ts` の 6(オーケストレーター)を、リードの指定(`permissionMode` 空、ガードあり)に合わせて直し、リードがシニアの worktree に Write すると拒否され、自分の worktree には書けることを確かめる段を足す。流すのは利用者に断ってから。
- [ ] **Step 2:** `mise run dev` で、1 リポのタスクを作り、リードが自分でブランチを切って直せること、シニアを立てたあとはその worktree を直せないことを見る。前の版で作ったソロのタスクがあれば、起動したあとリード付きになり、送ると引き継ぎが届くことを見る(実機の操作は利用者に頼む)。
- [ ] **Step 3:** 結果を PR の本文に書く。
