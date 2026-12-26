# ハーネス段 3: spec の承認とワークスペースの方針 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** シニアが実装の前に spec をリードに見せ、リードが通すまで編集とコミットをガードで止める。ワークスペースごとの方針ファイル `tsumugi.md` の文面を、リードとシニアの役割の指示に足す。

**Architecture:** 承認の状態はシニアごとに `agent.Agent` に持たせ、`state.json` に残す。承認が要るかはワークスペースの設定として `workspace.Workspace` に持つ。セッションを起動するとき(`main/spec.ts`)にワークスペースの設定と方針ファイルを読み、道具の顔ぶれ・ガードの縛り・指示の文面を決める(どれも次の再開まで変わらない)。承認したかどうかだけは、ガードが呼ばれるたびに今のタスクから引く。

**Tech Stack:** Bun、TypeScript(`hutch test`)、Claude Agent SDK のフック、Electrobun の `Utils`、React(Vitest)。

**Spec:** `docs/superpowers/specs/2026-12-26-org-harness-design.md` の 4.3、4.4 と 5 節の段 3

## Global Constraints

- 承認を求めるのはシニアだけ。リード(とリードのサブエージェント)には求めない。
- 承認待ちのシニアで止めるのは、担当の worktree の中の Edit・Write・MultiEdit・NotebookEdit と、Bash の git のコミット。読む、調べる、`Agent`、`ws_branch` は止めない。シニアのサブエージェントにも同じガードが掛かる(段 2 で確かめた PreToolUse の掛かり方と同じ)。
- 承認の単位は仕事 1 つ。`ws_spec` を送り直しても、承認済みを外さない。
- 承認の状態はアプリを再起動しても保つ。前の版の記録のシニア(承認の項目が無い)は承認済みとして読む。
- 承認が要るかはワークスペースごとの設定。新しいワークスペースも、前の版の記録のワークスペース(項目が無い)も「要る」。
- 承認が「要らない」ワークスペースでは、`ws_spec` と `ws_approve` を渡さず、ガードも止めない。そのあいだに作ったシニアは承認済みで作る。
- 方針ファイルは `<ワークスペースのディレクトリ>/tsumugi.md`。見出し `## リード` と `## シニア` の節を、その役割の指示の後ろに足す。ファイルが無ければ、アプリの雛形(厳しめ)を足す。ファイルがあれば雛形を使わない(節が無ければ何も足さない)。
- 指示・道具の顔ぶれ・承認が要るか・方針の文面は、起動のたびに読む。動いているセッションには次の再開まで効かない。
- ワークスペースを閉じてディレクトリを消すとき、`tsumugi.md` はリンクや空の `tasks/` と同じく消してよいものに数える。
- `~/.claude/` と利用者の権限設定には書かない。方針ファイルの雛形を書くのは「方針を開く」のときだけで、すでにあれば書かない。
- 画面の文言は今の書き方に合わせる(文言の洗い直しは段 4)。内部の識別子の改名と `docs/design.md` の書き換えも段 4。
- コメント、道具の説明、エラー文は日本語。不在は `undefined` で返さない。

## Review Focus

1. **承認待ちのシニアがコミットで作業を進める**: `git commit`、`git -C . commit -am x`、`env A=1 git commit` を拒否し、`git status`・`git diff`・`git log` は通す。→ Task 2 の `TestDecideUnapprovedCommit`
2. **アプリを再起動したら承認待ちに戻る/前の版のシニアが急に止まる**: 承認待ちと承認済みのシニアを書いて読み戻すと同じ。項目の無い古い行は承認済み。→ Task 1 の filestore のテスト
3. **方針ファイルが読めない(権限が無い、フォルダになっている)**: 起動は止めず、ログに残して雛形を足す。→ Task 4 の `TestSpecPolicyUnreadable`
4. **承認を「要らない」にしたあとで作ったシニア**: 承認済みで作られ、あとで「要る」に戻しても止まらない。→ Task 3 の `TestSpawnApprovalFollowsWorkspace`
5. **`ws_approve` にリードや居ない名前を渡す/2 回通す**: リードは `ConflictError`、居ない名前は `NotFoundError`、承認済みをもう一度通すと何も送らずにそう返す。→ Task 3 の `TestApprove*`

---

### Task 1: 承認の状態とワークスペースの設定と方針の文面(domain、filestore)

**Files:**
- Modify: `backend/src/domain/agent/agent.ts`(`Approval` と `Agent.approval`)
- Modify: `backend/src/domain/task/task.ts`(`approve`)、`backend/src/domain/task/spawn.ts`(`planSpawn` の結果に承認の状態は持たせない。作る側が渡す)
- Modify: `backend/src/domain/workspace/workspace.ts`(`specReview`)
- Create: `backend/src/domain/workspace/policy.ts`
- Modify: `backend/src/infra/filestore/task.ts`(`AgentRow.specPending`)、`backend/src/infra/filestore/workspace.ts`(`WorkspaceRow.specReview`)
- Test: `backend/src/domain/agent/agent.test.ts`、`backend/src/domain/task/task.test.ts`、`backend/src/domain/workspace/workspace.test.ts`、`backend/src/domain/workspace/policy.test.ts`、`backend/src/infra/filestore/task.test.ts`、`backend/src/infra/filestore/workspace.test.ts`

**Interfaces:**
- Produces:
  - `agent.Approval = "pending" | "approved"`、`agent.approvalPending`、`agent.approvalApproved`、`agent.isApproved(a: Approval): boolean`
  - `Agent.approval: Approval`(`AgentInit.approval?` で、省けば `approved`。`newAgent` は引数の最後に `approval: Approval` を足す。`newOrchestrator` は `approved`)
  - `Task.approve(name: agent.Name): Task`(シニアを名前で引き、`approved` にしたコピーを返す。リードの名前なら `ConflictError`「リードの spec は承認しません」、居なければ `NotFoundError`)
  - `Workspace.specReview: boolean`(`workspace.open(name, dir, repos, specReview = true)`)。`workspace.withSpecReview(w: Workspace, on: boolean): Workspace`
  - `policy.fileName = "tsumugi.md"`、`policy.strictTemplate: string`(雛形の全文。`## リード` と `## シニア` の 2 節)
  - `policy.section(file: Maybe<string>, role: agent.Role): string`(file が無ければ雛形の、あればファイルの、役割の節の本文。節が無ければ ""。リードは `## リード`、シニアは `## シニア`)

雛形の要点(文面は実装者が書く。4.2 の雛形と 4.4 の要点を満たすこと):
- リード: 要件に少しでも関わる点があれば、spec を通す前に利用者に上げる。リポが 1 つで、ほかに関わるリポが無ければ、自分で最後まで進めてよい。それ以外で、直しながら何度も試す作業や、複数のファイルにまたがる変更はシニアに任せる。
- シニア: 約束(API の形、名前、設定の値)を変えたくなったとき、範囲が広がりそうなとき、案を決めきれないときは、実装の前にリードに上げる。

- [ ] **Step 1: 失敗するテストを書く**
  - `TestApprove`: 承認待ちのシニア `aurora` を `approve` すると、そのシニアの `approval` だけが `approved` になる。承認済みにもう一度呼んでも同じ値で投げない。リードの名前(`lead`)は `ConflictError`、居ない名前は `NotFoundError`。
  - `TestNewAgentApproval`: `newAgent(..., approvalPending)` の `approval` が `pending`、`with` で写しても保つ。`newOrchestrator` は `approved`。
  - `TestWorkspaceSpecReview`: `open` の既定は `true`。`withSpecReview(w, false)` は `specReview` だけを変える。
  - `TestPolicySection`: file が無ければ雛形のリードの節(`## リード` の行は含めず、次の `## ` の前まで、前後の空白を落とす)。file が `"# x\n## シニア\nA\n## リード\nB\n"` ならリードは `B`、シニアは `A`。`## リード` が無い file ならリードは `""`。`### リード` や `## リードの補足` は節の見出しにしない。改行が `\r\n` でも同じ。
  - filestore: 承認待ちのシニアを書くと行に `specPending: true` が入り、読み戻すと `pending`。承認済みは `specPending` を書かない。`specPending` の無い古い行は `approved`。`specPending` が真偽値でなければ壊れたデータ(素の `Error`)。
  - filestore: `specReview` が `false` のワークスペースは行に `specReview: false` を書き、読み戻すと `false`。`true` は書かない。項目の無い古い行は `true`。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/domain src/infra/filestore`
Expected: FAIL(`approve`・`approval`・`specReview`・`policy` が無い)

- [ ] **Step 3: 実装する**(`newAgent` の呼び出し元は、この段では `approvalApproved` を渡しておく。Task 3 で spawn を直す。ソロから移すとき(`migrateSolo`)の元のエージェントは `approved` のまま)

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: シニアの spec の承認の状態と、ワークスペースの承認の設定と方針の文面を持たせる`

---

### Task 2: 承認待ちのシニアの編集とコミットをガードで止める(domain/guard、infra/agent)

**Files:**
- Modify: `backend/src/domain/guard/guard.ts`(`Request.unapproved`)、`backend/src/domain/guard/scope.ts`(`AgentGuard.approved`)
- Modify: `backend/src/infra/agent/guard.ts`(`decideAgentAsync` で `approved` を引く)
- Modify: `backend/src/main/spec.ts`(この段では `approved: async () => true` を入れておく。Task 4 で直す)、`backend/scripts/claude-smoke.ts` の `agentOpts`(同じく常に承認済み)
- Test: `backend/src/domain/guard/guard.test.ts`、`backend/src/infra/agent/guard.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `guard.Request.unapproved: boolean`(シニアの spec がまだ通っていないか。`decideLead` は見ない)
  - `AgentGuard.approved: (signal?: AbortSignal) => Promise<boolean>`(今の承認の状態。道具が呼ばれるたびに引く。投げたらガードは拒否する)
  - `guard.reasonUnapproved = "tsumugi: まだ spec が承認されていません。実装に入る前に spec を ws_spec でリードに送り、承認を待ってください。読む・調べる・ws_branch でブランチを切ることはできます。"`

- [ ] **Step 1: 失敗するテストを書く**
  - `TestDecideUnapprovedEdit`: `unapproved` で担当の worktree の中への Edit・Write・MultiEdit・NotebookEdit は `reasonUnapproved` で拒否。`detached` も真のときも `reasonUnapproved`(先に spec を送らせる)。worktree の外は今どおり「担当の worktree の外」の理由。
  - `TestDecideUnapprovedCommit`: `unapproved` で `git commit -m x`、`git -C . commit -am x`、`env A=1 git commit` を `reasonUnapproved` で拒否。`git status`、`git diff`、`git log`、`cat x.ts` は通す。
  - `TestDecideApproved`: `unapproved` が偽なら今のテストの結果のまま(既存のテストの `Request` に `unapproved: false` を足す)。
  - infra: `approved` が `false` を返すとき、担当の worktree の中への Write は拒否。`true` なら通す。`approved` が投げると `reasonFailed` で拒否。`approved` は道具が呼ばれるたびに呼ばれる(2 回呼んで、2 回目だけ `true` にすると 2 回目は通る)。
  - infra: `Agent` の呼び出しは、`approved` が `false` でも今どおり判定する(止めない)。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/domain/guard src/infra/agent` Expected: FAIL

- [ ] **Step 3: 実装する**(`decide` の中で、Edit の判定は worktree の中と分かったあと、Bash は今の `detached && commits` と同じ位置に `unapproved && commits` を置く。`commits` の判定は今のものを使い回す)

- [ ] **Step 4: `mise run test && mise run typecheck && mise run lint` が通る**

- [ ] **Step 5: コミット** `feat: spec が承認されるまで、シニアの編集とコミットをガードで止める`

---

### Task 3: ws_spec と ws_approve、シニアを作るときの承認の状態(app/orchestration、app/task)

**Files:**
- Modify: `backend/src/app/orchestration/tools.ts`(`wsTools` に `review` を足し、`ws_spec`・`ws_approve` を出す)
- Modify: `backend/src/app/orchestration/service.ts`(`submitSpec`、`approve`。`Spawner` に `approve` を足す)
- Modify: `backend/src/app/task/spawn.ts`、`backend/src/app/task/service.ts`(作るときにワークスペースの `specReview` で承認の状態を決める。`approve` の窓口を `mu` の中で)
- Test: `backend/src/app/orchestration/tools.test.ts`、`backend/src/app/orchestration/service.test.ts`、`backend/src/app/task/spawn.test.ts`、`backend/src/app/task/service.test.ts`

**Interfaces:**
- Consumes: `Agent.approval`、`Task.approve`、`Workspace.specReview`(Task 1)
- Produces:
  - `wsTools(role: agent.Role, caller: agent.ID, h: WsHandlers, review: boolean): ToolSpec[]`(`review` のとき、シニアに `ws_spec`、リードに `ws_approve` を足す)
  - `WsHandlers.submitSpec(caller: agent.ID, text: string, signal?): Promise<void>`(シニアの spec をリードに届ける。溜めただけなら `QueuedError` をそのまま投げる)
  - `WsHandlers.approve(caller: agent.ID, name: agent.Name, signal?): Promise<boolean>`(通したら `true`、もう承認済みなら `false`)
  - `Spawner.approve(id: task.ID, name: agent.Name, signal?): Promise<boolean>`(実装は `task.Service.approve`。保存して `TaskChanged` を出す。承認済みなら保存も発行もせず `false`)

道具の入力と返す文:
- `ws_spec`(シニア): 入力 `text`(必須。説明「spec の本文。目的、変えるもの、変えないもの、ほかのリポとの約束、確かめ方、迷っている点を書く」)。説明「実装に入る前に spec をリードに送り、承認を求める。承認されるまで編集とコミットはできない。範囲が広がったら送り直す」。リードには `［<名前> より spec の承認の依頼］` を頭に付けた本文が、シニアからのメッセージとして届く(頭の文の後ろに「ws_approve で通すか、ws_msg で理由を送って差し戻してください。」を 1 行足す)。返す文「spec をリードに送りました。承認を待ってください」。溜めただけのときは ws_msg と同じ `queuedNote`。
- `ws_approve`(リード): 入力 `name`(必須。説明「承認するシニアの名前」)。説明「シニアの spec を承認し、実装に入らせる。要件に関わる点があれば、通す前に利用者に確かめる」。通したらシニアに「リードが spec を承認しました。実装に入ってください。」を届け、「<名前> の spec を承認しました」を返す。もう承認済みなら何も届けず「<名前> の spec はもう承認済みです」を返す。

- [ ] **Step 1: 失敗するテストを書く**
  - `TestToolsByRole`: `review` が真ならシニアに `ws_spec`、リードに `ws_approve` が加わる。偽なら今の顔ぶれのまま。
  - `TestSubmitSpec`: シニアが送ると、リードに上の頭を付けた本文が送り手のシニアの名前で届く。本文が空白だけなら `ValidationError`。リードが呼ぶと `ConflictError`。
  - `TestApproveTool`: リードが `aurora` を通すと `Spawner.approve` を呼び、`aurora` に承認の知らせを届けて `true`。承認済みなら知らせを届けず `false`。リードでない caller は `ConflictError`。
  - `TestApproveLead` / `TestApproveUnknown`(task.Service): リードの名前は `ConflictError`、居ない名前は `NotFoundError`。どちらも保存しない。
  - `TestApprovePersists`(task.Service): 通すと保存され、`TaskChanged` が 1 回出る。
  - `TestSpawnApprovalFollowsWorkspace`(app/task): ワークスペースの `specReview` が真なら作ったシニアは `pending`、偽なら `approved`。
  - `TestApproveDeliverFails`: 承認を保存したあと知らせが溜まっただけ(`QueuedError`)なら、道具は成功にして「承認しました」を返す(承認はもう効いている)。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/app/orchestration src/app/task` Expected: FAIL

- [ ] **Step 3: 実装する**(`approve` の「承認済みか」の判定は domain。Service は読む → `approve` → 変わったら保存 → 発行、の順にする)

- [ ] **Step 4: `mise run test && mise run typecheck` が通る**

- [ ] **Step 5: コミット** `feat: シニアが ws_spec で spec を送り、リードが ws_approve で通す`

---

### Task 4: 起動のときに承認の設定と方針を読む(main/spec、infra/workspacedir、配線)

**Files:**
- Modify: `backend/src/main/spec.ts`(`spec` を `async` にし、ワークスペースと方針を読む)
- Modify: `backend/src/app/session/manager.ts`(`SpecFunc` を `Promise` を返す形に。`ensureStarted` で `await`)
- Modify: `backend/src/infra/workspacedir/workspacedir.ts`(`readPolicy`)
- Modify: `backend/src/main/compose.ts`(`SpecDeps` に `workspaces` と `policies` を渡す)
- Test: `backend/src/main/spec.test.ts`(無ければ足す)、`backend/src/infra/workspacedir/workspacedir.test.ts`、`backend/src/app/session/manager.test.ts`

**Interfaces:**
- Consumes: `policy.section`、`policy.fileName`、`Workspace.specReview`、`Agent.approval`(Task 1)、`AgentGuard.approved`(Task 2)、`wsTools(..., review)`(Task 3)
- Produces:
  - `SpecFunc = (t: task.Task, a: agent.Agent, signal?: AbortSignal) => Promise<StartOptions>`
  - `spec(t, a, d: SpecDeps, signal?): Promise<StartOptions>`。`SpecDeps` に `workspaces: { find(name: workspace.Name, signal?): Promise<workspace.Workspace> }` と `policies: { read(dir: fspath.Abs, signal?): Promise<Maybe<string>> }` を足す
  - `Dirs.readPolicy(dir: fspath.Abs, signal?): Promise<Maybe<string>>`(`<dir>/tsumugi.md` を UTF-8 で読む。無ければ `{ ok: false }`。ほかの失敗は投げる)

指示の組み立て:
- 役割の指示の後ろに、空行を挟んで `## ワークスペースの方針` と `policy.section` の本文を足す。本文が `""` なら何も足さない。
- 方針の読み出しが投げたら(取り消しは除く)、`console.warn("方針ファイルを読めません", { dir, err })` を残し、雛形の節を足す(`section({ ok: false }, role)`)。
- シニアは、ワークスペースの `specReview` が真で、自分が `pending` なら、指示に「実装に入る前に spec を `ws_spec` でリードに送り、承認を待ってください。」を足す。
- ガード: `specReview` が真なら `approved` は呼ばれるたびに `d.tasks.find(t.id)` から自分の `approval` を引く。偽なら常に `true`。
- 道具: `wsTools(a.role, a.id, d.handlers(), w.specReview)`。

- [ ] **Step 1: 失敗するテストを書く**
  - `TestSpecPolicyFile`: 方針ファイルに `## リード\nL\n## シニア\nS\n` があれば、リードの `systemPrompt` は `## ワークスペースの方針\nL` で終わり、シニアは `S` で終わる。
  - `TestSpecPolicyTemplate`: ファイルが無ければ、雛形の節で終わる。
  - `TestSpecPolicyUnreadable`: 読み出しが投げたら、起動の指定は作れ(投げない)、雛形の節で終わる。
  - `TestSpecReviewOff`: `specReview` が偽なら、シニアの道具に `ws_spec` が無く、`guard.approved()` は `true`、指示に `ws_spec` の文が無い。
  - `TestSpecReviewLive`: `specReview` が真で、起動のあとにタスクのシニアを承認済みにすると、同じ `guard.approved()` が `true` を返す。
  - workspacedir: `tsumugi.md` が無ければ `{ ok: false }`、あれば中身、フォルダなら投げる。
  - manager: `spec` が投げたら、起動せずに状態を `stopped` に戻して投げる(今の `prepare` の失敗と同じ)。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/main src/infra/workspacedir src/app/session` Expected: FAIL

- [ ] **Step 3: 実装する**(ワークスペースはタスクの `t.workspace` で引く。方針のディレクトリは `Workspace.dir`)

- [ ] **Step 4: `mise run test && mise run typecheck && mise run lint` が通る**

- [ ] **Step 5: コミット** `feat: 起動のたびにワークスペースの方針と承認の設定を読み、指示と道具とガードに反映する`

---

### Task 5: 方針を開く・承認の設定を切り替える窓口と、閉じるときの片づけ(app/workspace、main、rpc)

**Files:**
- Modify: `backend/src/app/workspace/service.ts`(`setSpecReview`、`preparePolicy`)
- Modify: `backend/src/infra/workspacedir/workspacedir.ts`(`ensurePolicy`、`removeIfOnlyLinks` が `tsumugi.md` を消してよいものに数える)
- Modify: `backend/src/rpc/schema.ts`、`backend/src/rpc/views.ts`(`WorkspaceView.specReview`)
- Modify: `backend/src/main/service.ts`、`backend/src/main/rpc.ts`、`backend/src/main/compose.ts`、`backend/src/main/electrobun.ts`(`openPath`)
- Test: `backend/src/app/workspace/service.test.ts`、`backend/src/infra/workspacedir/workspacedir.test.ts`、`backend/src/main/service.test.ts`

**Interfaces:**
- Consumes: `workspace.withSpecReview`、`policy.strictTemplate`、`policy.fileName`(Task 1)
- Produces:
  - `workspace.Service.setSpecReview(name: workspace.Name, on: boolean, signal?): Promise<void>`(無ければ `NotFoundError`)
  - `workspace.Service.preparePolicy(name: workspace.Name, signal?): Promise<fspath.Abs>`(方針ファイルが無ければ雛形を書き、そのパスを返す)
  - `Dirs.ensurePolicy(dir: fspath.Abs, template: string, signal?): Promise<fspath.Abs>`(`<dir>/tsumugi.md` が無ければ `template` を書く(`wx` で開き、もうあれば書かない)。パスを返す)
  - RPC: `openPolicy: Request<{ name: string }, void>`、`setSpecReview: Request<{ name: string; on: boolean }, void>`。`WorkspaceView.specReview: boolean`
  - host: `openPath: (path: string) => boolean`(`Utils.openPath`。開けなければ `ConflictError`「方針ファイルを開けません」)

- [ ] **Step 1: 失敗するテストを書く**
  - `TestSetSpecReview`: 切り替えると保存され、`list` の値が変わる。居ない名前は `NotFoundError`。
  - `TestPreparePolicy`: 無ければ雛形を書いてパスを返す。あれば中身を変えずにパスを返す。
  - workspacedir: リンクと空の `tasks/` と `tsumugi.md` だけなら消して `true`。ほかのファイルがあれば何も消さず(`tsumugi.md` も残す)`false`。`tsumugi.md` がフォルダなら消さずに `false`。
  - main: `openPolicy` は `preparePolicy` のパスを `openPath` に渡す。`openPath` が `false` なら `conflict`。`tree` の各ワークスペースに `specReview` が入る。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `cd backend && hutch test src/app/workspace src/infra/workspacedir src/main` Expected: FAIL

- [ ] **Step 3: 実装する**(`Utils.openPath` が Electrobun 2.0.8 に無ければ、`infra/proc` の `run` で macOS は `open`、Windows は `explorer.exe` に渡す `openPath` を infra に置き、`electrobun.ts` からはそれを使う。どちらにしたかを PR に書く)

- [ ] **Step 4: `mise run test && mise run typecheck && mise run lint` が通る**

- [ ] **Step 5: コミット** `feat: ワークスペースの方針を開き、spec の承認の要る・要らないを切り替える`

---

### Task 6: ワークスペースのメニュー(frontend)

**Files:**
- Modify: `frontend/src/api/client.ts`、`frontend/src/api/electrobun.ts`(`openPolicy`、`setSpecReview`)
- Modify: `frontend/src/features/workspace/WorkspaceMenu.tsx`、`frontend/src/app/Shell.tsx`
- Modify: `frontend/src/features/workspace/WorkspaceMenu.stories.tsx`(あれば。`specReview` の両方)
- Test: `frontend/src/features/workspace/WorkspaceMenu.test.tsx`(無ければ足す)

**Interfaces:**
- Consumes: RPC の `openPolicy`・`setSpecReview`・`WorkspaceView.specReview`(Task 5)
- Produces: `WorkspaceMenu` の props に `onOpenPolicy: (name: string) => void` と `onToggleSpecReview: (name: string, on: boolean) => void`

項目(選んでいるワークスペースがあるときだけ、「新しいワークスペース」と「<名前> を閉じる」のあいだに置く):
- 「方針を開く」(アイコン `FileText`)
- `specReview` が真なら「spec の承認を求めない」、偽なら「spec の承認を求める」(アイコン `ShieldCheck`)。選ぶと `onToggleSpecReview(name, !specReview)`。

- [ ] **Step 1: 失敗するテストを書く**
  - 選んでいるワークスペースの `specReview` が真なら「spec の承認を求めない」が出て、押すと `onToggleSpecReview("ws", false)`。偽なら「spec の承認を求める」で `true`。
  - 「方針を開く」を押すと `onOpenPolicy("ws")`。
  - 選んでいるワークスペースが無ければ、どちらも出ない。
  - Shell: 切り替えが通ったらツリーのクエリを無効化して取り直す。失敗したら今のエラーの出し方(ほかのメニューの操作と同じ)で出す。

- [ ] **Step 2: 走らせて失敗を確かめる** Run: `mise run web-test` Expected: FAIL

- [ ] **Step 3: 実装する**

- [ ] **Step 4: `mise run web-test && mise run web-lint` が通り、`cd frontend && bun run format:check` が通る**

- [ ] **Step 5: コミット** `feat: ワークスペースのメニューに方針と spec の承認の切り替えを足す`

---

### Task 7: シニアとリードの決まりの文面(同梱のスキル)と実機の試験

**Files:**
- Modify: `backend/src/infra/plugin/files/skills/agent-rules/SKILL.md`
- Modify: `backend/src/infra/plugin/files/skills/lead/SKILL.md`
- Modify: `backend/scripts/claude-smoke.ts`(承認待ちのシニアの段を足す)
- Test: `backend/src/infra/plugin/plugin.test.ts`(文面の要点を確かめるテストがあれば、それに足す)

**Interfaces:**
- Consumes: `ws_spec`・`ws_approve`(Task 3)、`AgentGuard.approved`(Task 2)

文面に入れること:
- agent-rules(シニア):
  - 決めてよいこと: 実装の細部、そのリポの中の構造、ジュニア(`Agent`)を使うかどうか。
  - リードに上げること: 約束(API の形、名前、設定の値)を変えたくなったとき、範囲が広がりそうなとき、案が複数あって決めきれないとき、仕事を分けて並べたいとき。
  - 自分で同僚を立てない。並べたいときはリードに上げる。
  - `ws_spec` があれば、実装に入る前に spec を送る。書くこと: 目的、変えるもの、変えないもの、ほかのリポとの約束、確かめ方、迷っている点。作り方は問わない。承認を待つあいだは、読む・調べる・ブランチを切ることはしてよい。範囲が広がったら送り直す。spec 自体が複数に分かれるなら、別の仕事としてリードに上げる。
- lead(リード):
  - spec が届いたら読み、`ws_approve` で通すか、`ws_msg` で理由を送って差し戻す。要件に関わる点があれば、通す前に利用者に上げる。どこまで上げるかはワークスペースの方針に従う。
  - 1 人のシニアに任せる仕事は 1 つ。承認済みのシニアに別の仕事を `ws_msg` で渡さない。別の仕事は新しいシニアを `ws_spawn` で立てる。
  - 自分の作業には承認は要らない。
  - どこまで自分でやり、何を任せるかは、指示の後ろの「ワークスペースの方針」に従う(今の「自分でやる範囲」の節を、方針を指す形に改める)。

- [ ] **Step 1: 文面を書く**

- [ ] **Step 2: `mise run test` が通る**(プラグインのファイルの書き出しのテストを含む)

- [ ] **Step 3: 実機の試験に段を足す**: `7. シニア: 承認待ちのあいだ worktree への Write と git commit をガードが拒否し、承認後は書ける`(`agentOpts` の `approved` を、最初は `false`、`ws_approve` に当たる切り替えのあとで `true` を返す閉包にする)。`cd backend && bun scripts/claude-smoke.ts` で 7 が通ることを確かめる(claude にログインした手元で流す。流せなければ、そう PR に書いて利用者に頼む)。

- [ ] **Step 4: コミット** `docs: シニアとリードの決まりに spec の承認と方針を足す`
