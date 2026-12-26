# ハーネス段 1: リポを途中で足す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** オーケストレーターが作業の途中でリポをタスクに足せるようにし、リポを選ばずにタスクを作れるようにする。

**Architecture:** 足す処理は `app/task` の `Service.add`(fetch → デフォルトブランチ → detached の worktree → 保存)に置き、昇格(`promote.ts`)と同じく fetch は `mu` の外、保存は `mu` の中で行う。名前からリポを引く規則は `domain/repo` に置く。`ws_add` と、`ws_spawn` が先に足す処理は、どちらも `orchestration.Service` から `Spawner.add` を呼ぶ。

**Tech Stack:** Bun、TypeScript(`hutch test`)、React(`npm test`)。

**Spec:** `docs/superpowers/specs/2026-12-26-org-harness-design.md` の 4.1 と 5 節の段 1

## Global Constraints

- この段では、オーケストレーターの縛り(`orchestratorDisallowed`、`orchestratorAllowed`)は変えない。
- リポを選ばないタスクは、オーケストレーター付きで作る。リポが 1 つならソロ、2 つ以上ならオーケストレーター付き(今と同じ)。
- worktree は `git worktree add --detach tasks/<タスク>/<名前> origin/<デフォルトブランチ>`(今の `addDetachedWorktree`)。置き場所の名前の決め方は今の `planAdded` に従う。
- 同じリポのエージェントの上限は今のまま(1 タスク 5 体、`maxAgents`)。
- コメント、道具の説明、エラー文は日本語。既存のコメントの書き方(`// 名前 は〜`)に合わせる。
- `undefined` や `null` で「不在」を返さない(CLAUDE.md の原則 2)。

## Review Focus

1. **もうタスクにあるリポを `ws_add` する**: 名前でもフルパスでも(大文字と小文字の違いも)、fetch せずに今の名前を返す。→ Task 3 の `TestAddExisting*`
2. **同じフォルダ名のリポが置き場所に 2 つある**: 名前で足すと、どちらかを勝手に選ばず、フルパスを並べて断る。→ Task 1 の `TestResolveAmbiguous`
3. **デフォルトブランチが分からないリポ**: 道具の結果に候補を並べ、`base` を渡して呼び直せと伝える(画面のダイアログは出せない)。→ Task 3 の `TestAddNeedBase`
4. **タスクのブランチ名が決まったあとで足すリポに、同じ名前のブランチがもうある**: 足す前に断る(足してから `ws_spawn` で失敗すると worktree だけ残る)。→ Task 3 の `TestAddBranchTaken`
5. **リポを 0 個で作ったタスク**: 役割の指示が「リポは で」と崩れず、閉じるときも worktree 無しで閉じられる。→ Task 5 の `TestOrchestratorPromptNoRepos`、Task 2 の `TestCloseNoRepos`

---

### Task 1: 名前かパスからリポを引く(domain/repo)

**Files:**
- Modify: `backend/src/domain/repo/candidate.ts`(`resolve` を足す)
- Modify: `backend/src/domain/repo/repo.ts`(窓口から `resolve` を出す)
- Test: `backend/src/domain/repo/repo.test.ts`

**Interfaces:**
- Produces: `repo.resolve(ref: string, cs: readonly Candidate[]): Path`

- [ ] **Step 1: 失敗するテストを書く**

`repo.test.ts` に、`judge` で作った候補を使って足す:

- `TestResolveAbsPath`: `ref` が絶対パスなら候補に無くても `newPath(ref)` を返す(候補を見ない。画面で選べるのと同じく、置き場所の外でもよい)。
- `TestResolveName`: 候補 `/r/a/aurora`、`/r/b/nimbus` で `resolve("aurora", cs).toString() === "/r/a/aurora"`。大文字と小文字は区別しない(`"Aurora"` でも同じ)。
- `TestResolveAmbiguous`: 候補 `/r/a/aurora`、`/r/b/aurora` で `ValidationError`。文に両方のフルパスと「フルパスで指定してください」が入る。
- `TestResolveNotFound`: 当たる候補が無ければ `NotFoundError`、文は `置き場所の下にリポジトリがありません: <ref>`。
- `TestResolveProblem`: 当たった候補が `problemNoOrigin` なら `ValidationError`、文に `origin がありません` が入る(`message(p)` の文)。`problemBadName` の候補は名前を持たないので当たらない。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/domain/repo/repo.test.ts`
Expected: FAIL(`resolve` が無い)

- [ ] **Step 3: `resolve(ref, cs): Path` を `candidate.ts` に書き、`repo.ts` の export に足す**

絶対パスかの判定は `fspath.newAbs` が `ValidationError` を投げるかで見る。名前の比較は `equalFold(c.path.name(), ref)`(`problemBadName` は `path` が空なので先に除く)。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `cd backend && hutch test src/domain/repo/repo.test.ts`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend/src/domain/repo
git commit -m "feat: リポを名前か本体のパスで引けるようにする"
```

---

### Task 2: リポを選ばずにタスクを作る(domain/task、app/task の create)

**Files:**
- Modify: `backend/src/domain/task/checkout.ts`(`addCheckouts` を足す)
- Modify: `backend/src/domain/task/task.ts`(メソッドの窓口)
- Modify: `backend/src/app/task/service.ts`(`create` の 0 個を通す)
- Modify: `backend/src/main/service.ts`(`createTask` のコメント)
- Test: `backend/src/domain/task/checkout.test.ts`、`backend/src/app/task/service.test.ts`

**Interfaces:**
- Produces: `Task.addCheckouts(cs: readonly Checkout[]): Task`(ソロなら `ConflictError`「ソロのタスクにはリポを足せません」。`planAdded` の結果を渡す前提で、名前の検査はしない)

- [ ] **Step 1: 失敗するテストを書く**

- `checkout.test.ts` の `TestAddCheckouts`: オーケストレーター付きのタスクに `addCheckouts([c])` すると `checkouts` の末尾に `c` が入り、元の Task は変わらない。ソロでは `ConflictError`。
- `service.test.ts` の `TestCreateNoRepos`: `repos: []` で作ると、`isOrchestrated()`、`checkouts` が空、オーケストレーターの作業場所が `task.dirFor(ws, name)`。fetch と `addDetachedWorktree` は呼ばれない。タスクのディレクトリができている(今の 2 つ以上のときと同じ扱い。`Dirs` に作る手段が無ければ Step 3 を参照)。
- `service.test.ts` の `TestCloseNoRepos`: 上で作ったタスクを `close` でき、worktree を消す呼び出しが無い。
- 今の `noRepos` のテスト(`service.test.ts:103` 付近)は消す。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/domain/task/checkout.test.ts src/app/task/service.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

- `addCheckouts` を `checkout.ts` に書き、`Task` に 1 行の窓口を足す。
- `Service.create` から `noRepos` の検査と定数を消す。`createTask` の分岐は `cs.length === 1` ならソロ、それ以外はオーケストレーター付きのまま(0 個は後者に入る)。
- リポが 0 個だと worktree を作らないので、タスクのディレクトリができない。オーケストレーターの `cwd` になるので要る。`Dirs` に `mkdirAll(dir: fspath.Abs, signal?): Promise<void>` を足し(実装は `infra/workspacedir`)、`create` で `cs` が空のときだけ作る。失敗時の `cleanup` はそのまま(ディレクトリを消す)。
- `create` と `main/service.ts` の `createTask` のコメントを「リポが 1 つならソロ、それ以外(0 個を含む)はオーケストレーターのいるタスク」に直す。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `mise run test && mise run typecheck`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend/src
git commit -m "feat: リポを選ばずにタスクを作れるようにする"
```

---

### Task 3: タスクにリポを足す(app/task の add)

**Files:**
- Create: `backend/src/app/task/add.ts`
- Modify: `backend/src/app/task/service.ts`(`Deps.repos`、`add` の窓口)
- Modify: `backend/src/main/compose.ts`(`repos` に `workspaceService` を渡す)
- Test: `backend/src/app/task/add.test.ts`(フェイクは `helpers.test.ts` のものを使う)

**Interfaces:**
- Consumes: `repo.resolve`(Task 1)、`Task.addCheckouts`(Task 2)、今の `pick`、`requireBranchFree`、`planAdded`
- Produces:
  - `task.Deps.repos: RepoFinder`、`interface RepoFinder { repos(signal?: AbortSignal): Promise<repo.Candidate[]> }`(`workspace.Service.repos` が満たす)
  - `Service.add(id: task.ID, ref: string, base: branch.Name, signal?): Promise<Added>`
  - `type Added = { readonly checkout: task.Checkout; readonly added: boolean }`(`service.ts` から export。orchestration は同じ形の型を自分で持つ)

- [ ] **Step 1: 失敗するテストを書く**

`add.test.ts`:
- `TestAddByName`: 候補に `/r/a/nimbus` があるオーケストレーター付きのタスクで `add(id, "nimbus", zeroName)` → `added: true`、`checkout.name` が `nimbus`、`worktree` が `<タスク>/nimbus`。`fetch` と `addDetachedWorktree(repoDir, worktree, base)` が呼ばれ、保存したタスクの `checkouts` に入り、`TaskChanged` が 1 回出る。
- `TestAddExistingByName` / `TestAddExistingByPath`: もうある `aurora` を `"aurora"`、`"/R/A/AURORA/"` で足すと `added: false` で今のチェックアウトを返し、fetch も保存も発行もしない。候補も引かない(`repos` を呼ばない)。
- `TestAddNameClash`: 今ある `aurora`(`/r/a/aurora`)と別の `/r/b/aurora` をフルパスで足すと、名前が `b-aurora`(今の `planAdded` の規則)。
- `TestAddBranchTaken`: タスクのブランチ名が `fix-login` に決まっていて、足すリポに `fix-login` があれば `ConflictError` で、worktree を作らない。
- `TestAddDirTaken`: 置き場所のディレクトリがもうあれば `ConflictError`(`promote.ts` の `dirTaken` と同じ文)。
- `TestAddWorktreeFails`: `addDetachedWorktree` が失敗したら、そのディレクトリを消してから投げる。
- `TestAddSolo`: ソロのタスクでは fetch の前に `ConflictError`。
- `TestAddFetchFails`: fetch の失敗は `FetchFailedError`(`pick` のまま)。
- `TestAddNeedBase`: デフォルトブランチが分からず候補が `main`、`develop` なら、`NeedBaseError` ではなく `ConflictError` を投げ、文に `main`、`develop` と「base に選んだものを渡して呼び直してください」が入る(呼ぶのは道具だけなので、道具に読ませる文にする。orchestration は app/task を import しないため、ここで包む)。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/app/task/add.test.ts`
Expected: FAIL

- [ ] **Step 3: `add.ts` に `add(d, mu, id, ref, base, signal): Promise<Added>` を書き、`Service.add` から渡す**

流れは `promote.ts` に合わせる:
1. タスクを読み、ソロなら断る。`findCheckout(ref)` が当たれば `added: false` で返す(`NotFoundError` だけを「無い」とみなす)。
2. `repo.resolve(ref, await d.repos.repos(signal))` でリポを決め、`pick(d, [{ repo, base }])` で fetch とデフォルトブランチ(mu の外)。
3. `mu.run` の中で読み直し、もう一度ソロと既存を確かめる(fetch のあいだに足されたかもしれない。足されていれば `added: false`)。ブランチ名が決まっていれば `requireBranchFree(d, t.branch, [repoDir], "", signal)`。`planAdded` → 置き場所が無いことを確かめる → `addDetachedWorktree` → `update(cur => cur.addCheckouts(cs))` → `TaskChanged`。
4. 保存に失敗したら、作った worktree とディレクトリを消してから投げる。
5. `pick` の `NeedBaseError` は 2 で捕まえ、`TestAddNeedBase` の `ConflictError` に包み直す(`cause` に元のエラー)。

`promote.ts` の `requireVacant`、`addAdded`、`removeAdded` は 1 件でも使えるので、`promote.ts` から export して使い回す(写さない)。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `mise run test && mise run typecheck`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend/src
git commit -m "feat: タスクにリポを途中で足せるようにする"
```

---

### Task 4: `ws_add` と、タスクに無いリポへの `ws_spawn`(app/orchestration)

**Files:**
- Modify: `backend/src/app/orchestration/tools.ts`(`ws_add`、`ws_spawn` の説明)
- Modify: `backend/src/app/orchestration/service.ts`(`Spawner.add`、`Service.add`、`Service.spawn`)
- Test: `backend/src/app/orchestration/tools.test.ts`、`backend/src/app/orchestration/service.test.ts`

**Interfaces:**
- Consumes: `task.Service.add`(Task 3。型は import せず、同じ形の `Added` を `orchestration/service.ts` に置く)
- Produces:
  - `Spawner.add(id: task.ID, ref: string, base: branch.Name, signal?): Promise<Added>`
  - `WsHandlers.add(caller: agent.ID, input: AddInput, signal?): Promise<Added>`、`type AddInput = { readonly repo: string; readonly base: branch.Name }`(base のゼロ値は「渡していない」)
  - `addedText(a: Added, taskDir: fspath.Abs): string`(`tools.ts`。道具の結果の文)

- [ ] **Step 1: 失敗するテストを書く**

`tools.test.ts`:
- `TestToolsByRole` を直す: オーケストレーターは `ws_msg`、`ws_ls`、`ws_spawn`、`ws_add`。エージェントは今のまま(`ws_add` を出さない)。
- `TestAddForwards`: `ws_add` に `{ repo: "nimbus" }` を渡すと `h.add(caller, { repo: "nimbus", base: zeroName })`。`{ repo, base: "develop" }` なら base が `develop`。
- `TestAddText`: `added: true` なら `nimbus を足しました（/r/a/nimbus、デフォルトブランチ main）。worktree は <タスク>/nimbus にあります。`、`added: false` なら `nimbus はもうこのタスクにあります（/r/a/nimbus、デフォルトブランチ main）。` で始まる。どちらも、起動したあとに足した worktree は `git -C` で読むと確認が出ることを 1 文で添える。

`service.test.ts`:
- `TestAddRequiresOrchestrator`: エージェントが呼ぶと `requireOrchestrator` の断り。
- `TestSpawnAddsRepoFirst`: `spawn` は `spawner.add(t.id, input.repo, zeroName)` を呼び、返ったチェックアウトの名前で `spawner.spawn` を呼ぶ(タスクに無いリポは足してから作る。もうあれば `add` は何もしない)。
- `TestSpawnAddFails`: `add` が失敗したら `spawn` を呼ばず、指示も届けない。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/app/orchestration`
Expected: FAIL

- [ ] **Step 3: 実装する**

- `ws_add` の説明: 「タスクにリポを足す。fetch して、ブランチなしの worktree `<タスクのディレクトリ>/<名前>` を作り、名前を返す。もうタスクにあれば何もせず今の名前を返す。調べるためにリポを読むときも、本体の checkout ではなく、足した worktree を読む」。入力は `repo`(「リポジトリの置き場所の下で見つかったリポの名前か、本体の絶対パス」、必須)と `base`(「デフォルトブランチが分からないと言われたときだけ渡す」、任意)。
- `ws_spawn` の `repo` の説明を「作業するリポ。タスクにまだ無ければ先に足す(ws_add と同じ)。リポの名前か本体の絶対パス」に、道具の説明の「タスクのリポに」を「リポに」に直す。
- `Service.add`: タスクを引き、`requireOrchestrator(caller)`、`spawner.add`。
- `Service.spawn`: `requireOrchestrator` のあと、`spawner.add` → `spawner.spawn(t.id, added.checkout.name.toString(), ...)`。`Spawner.spawn` の `ref` の扱いは変えない。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `mise run test && mise run typecheck`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend/src
git commit -m "feat: オーケストレーターに ws_add を渡し、ws_spawn でタスクに無いリポを足す"
```

---

### Task 5: 役割の指示とスキルの文面(main/spec、プラグイン)

**Files:**
- Modify: `backend/src/main/spec.ts`(`orchestratorPrompt`)
- Modify: `backend/src/infra/plugin/files/skills/orchestrator/SKILL.md`
- Test: `backend/src/main/spec.test.ts`

**Interfaces:**
- Consumes: なし(文面だけ)

- [ ] **Step 1: 失敗するテストを書く**

`spec.test.ts`:
- `TestOrchestratorPromptNoRepos`: チェックアウトが 0 個なら「リポはまだありません。要るリポは `ws_add` で足します。」が入り、「リポは で」を含まない。
- 今のリポのあるテストに、`ws_add` で足せることが入るのを足す。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `cd backend && hutch test src/main/spec.test.ts`
Expected: FAIL

- [ ] **Step 3: 文面を直す**

- `orchestratorPrompt`: 0 個とそれ以外で、リポの文を分ける。どちらにも「リポは途中で `ws_add` で足せます」を入れる。
- `SKILL.md`:
  - 「使える道具」に `ws_add` を足す。
  - 節「リポを足すとき」を足す: 触るリポが決まったら、`ws_spawn` の前でも調べるためでも `ws_add` で足す。調べるときも本体の checkout は読まず、足した worktree を読む(本体は古い、別のブランチ、作業中の変更がありうる)。新しいリポは `gh repo create` と clone をリポジトリの置き場所の下に行ってから `ws_add` で足す。デフォルトブランチが分からないと断られたら、候補から選んで `base` を渡す(決められなければ利用者に聞く)。
  - 「いつ `ws_spawn` するか」の「1 リポにエージェント 1 体が基本」と「同じリポの 2 体目は、はっきり別の作業があるときだけ」を改める: 互いに待たずに進められる作業(触るファイルが重ならない、片方の結果を前提にしない)は、同じリポでも 1 件ずつエージェントを作って並べる。1 体にまとめて順に進めさせない。重なる作業は 1 体にまとめる。上限の 5 体を超える分は、空いたエージェントに `ws_msg` で次を渡す。
  - 「ソロから引き継いだとき」の 2 体目の箇条も同じ考えに合わせる。
  - 「`ws_spawn` はタスクに無いリポを先に足す」を 1 行足す。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `mise run test && mise run typecheck`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add backend/src
git commit -m "docs: オーケストレーターにリポの足し方と同じリポでの並べ方を伝える"
```

---

### Task 6: 画面でリポを任意にする(frontend)

**Files:**
- Modify: `frontend/src/features/task/NewTaskDialog.tsx`
- Test: `frontend/src/features/task/NewTaskDialog.test.tsx`
- Modify: `frontend/src/features/task/NewTaskDialog.stories.tsx`(リポを選ばない状態の話があれば足す)

**Interfaces:**
- Consumes: `createTask`(RPC の形は変わらない。`repos: []` を送れる)

- [ ] **Step 1: 失敗するテストを書く**

- `TestCreateWithoutRepos`: タスク名だけ入れると「作る」が押せ、`repos: []` で `createTask` を呼ぶ。
- 選んだ数ごとの添え書き: 0 個 →「選ばずに作ると、オーケストレーターが要るリポジトリを足しながら進めます」、1 個 →「2 つ以上選ぶと、オーケストレーターがまとめ役になります」(今のまま)、2 個以上 → 今のまま。
- 「外して作る」は、取得できたリポが 0 個なら今と同じく出さない(リポを選んだつもりの利用者に、空のタスクを作らせない)。

- [ ] **Step 2: 走らせて失敗を確かめる**

Run: `mise run web-test`
Expected: FAIL

- [ ] **Step 3: 実装する**

`canCreate` から `repos.length > 0` を外す。`createWithoutFailed` と `FetchFailedBanner` の `canRetry` には `fetched.length > 0` を残す。添え書きは選んだ数で 3 つに分ける。ファイル先頭のコメント(20 行目)も直す。

- [ ] **Step 4: 走らせて通るのを確かめる**

Run: `mise run web-test && mise run web-lint`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add frontend/src
git commit -m "feat: リポジトリを選ばずにタスクを作れるようにする(画面)"
```

---

### Task 7: 実機で確かめる

- [ ] **Step 1:** `mise run dev` で起動し、リポを選ばずにタスクを作る。オーケストレーターに「<リポ名> を足して、README の 1 行目を教えて」と頼み、`ws_add` で足して読めること、サイドバーと閉じる確認に足したリポが出ることを見る。
- [ ] **Step 2:** 同じタスクで、互いに関係のない小さな作業を 2 件頼み、同じリポに 2 体並べて作ることを見る。
- [ ] **Step 3:** 結果を PR の本文に書く。`docs/design.md` は段 4 で書き換えるので、ここでは触らない。
