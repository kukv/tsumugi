# 段階 3: infra を TS に移す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go の `internal/config` と `internal/infra` のうち、Claude に関わらないもの（git、gh、ghq、リポの探し方、ワークスペースのディレクトリ、ログインシェルの環境変数、ログ、保存）を、Go のテストごと `backend/src/infra/` に訳す。Go 版には触れない。

**Architecture:** infra は app の境界（interface）を満たす実装なので、各タスクで、実装する境界の型を Go の `internal/app/<ctx>/` から `backend/src/app/<ctx>/` に型だけ写す（サービスは段階 5）。層の向きはテストで確かめる。外のコマンドは 1 つの起動の補助（`infra/proc`）を通す。書き方の決まりは `.claude/rules/ts-infra.md` に置く。

**Tech Stack:** TypeScript 5.9、`bun:test`、`node:fs/promises`・`node:child_process`・`node:path`・`node:os`（Bun で動く）

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`（4 節の段階 3、5.1 節、5.6 節）

## Global Constraints

- Go のコード（`internal/`、`main.go`）と `frontend/` には触れない。`go run` をリポの中で流さない（今の Go 版のアプリが起動し、利用者の `~/Library/Application Support/tsumugi` を書き換える）。利用者の dotfiles に書き込まない。
- 移さないもの: `internal/infra/claude`、`internal/infra/plugin`（段階 4）、`internal/infra/macwindow`（スペックのノンゴール）、`internal/infra/filestore/migrate.go` とそのテスト（前の版のデータは捨てる。利用者の判断）。
- 配置: Go の `internal/infra/<pkg>/<file>.go` → `backend/src/infra/<pkg>/<file>.ts`、`internal/config` → `backend/src/infra/config/`。テストは隣の `<file>.test.ts`。OS ごとの `xxx_unix.go` / `xxx_windows.go` は 1 つのファイルにまとめ、`process.platform` で分ける（分けるのは infra の中だけ）。`_unix_test.go` / `_windows_test.go` のテストは `test.skipIf(...)` で OS を絞る（CI は macOS と Windows の両方で流れる）。
- 層: `infra` は `domain`・`app`（型だけ）・`infra` の中を import してよい。`app` は `domain` と `app` だけ。`domain` は今のまま。`main/` を import してよいのは `main/` だけ。T1 で層のテストを足す。
- app の境界の型: Go の `internal/app/<ctx>/` の interface を、`backend/src/app/<ctx>/<file>.ts` に TS の `interface` として写す（Go と同じファイル名。サービスや関数は写さない）。実装のファイルでは `export const _check: app.Xxx = new Impl(...)` ではなく、クラスに `implements app.Xxx` を付けて型で確かめる。
- 非同期: Go の `ctx context.Context` を取るメソッドは、TS では `Promise` を返し、最後の引数に `signal?: AbortSignal` を取る（取り消しは子のプロセスにも伝える）。`ctx` を取らない Go の関数は同期のままにする。
- 外のコマンド: `git`・`gh`・`ghq`・ログインシェルの起動は、T1 の `infra/proc/proc.ts` の `run` だけを通す。シェルを通さない（`spawn(cmd, args, { shell: false })`）。Go の `exec.Cmd` に渡していた `Dir`・`Env`・標準入力を同じように渡す。Windows の `.cmd` / `.bat` の扱いは Go の `exec` と同じにする（`gh` などは PATH の上の `.exe` を探す）。
- エラー: domain のエラー（`ValidationError` / `NotFoundError` / `ConflictError`）に包む場所と文は Go と同じにする（`.claude/rules/error-handling.md` の infra の項）。git と gh の失敗の理由（標準エラーの末尾など）の切り方も Go のまま。Go が `%v` で包む壊れた保存データのエラーは、`NotFoundError` と取り違えない形（素の `Error` か、`cause` に持つ）にする。
- 文字列: `strings.TrimSpace` / `EqualFold` / `ToLower` と並べ替えは `domain/strings.ts` を使う（`.claude/rules/ts-domain.md`）。JS の `trim()` / `toLowerCase()` / `sort()` の既定の比較を使わない（ASCII だけと決まっているところを除く）。
- 保存の形式: Go と同じ JSON のファイル（`state.json`、`commands.json`、時系列の `events/*.jsonl`、溜め置き）と、同じ行の形（`xxxRow`）にする（Go のテストをそのまま訳せるため。スペック 5.6 節で形式はビルダーに任せる、とある。**この計画の判断**）。ただし `version` は Go の最新の版の値から始め、前の版からの移行は持たない。原子的な書き込み（一時ファイル → rename）など、Go が書き込みで守っていることは同じに守る。
- 状態の置き場所: `infra/config` は、Go と同じ形の関数（アプリの置き場所とログの置き場所）を持ち、ディレクトリの名前だけ `tsumugi` から識別子 `dev.kukv.tsumugi` に替える（スペック 5.6 節。Go 版と場所をぶつけない）。Electrobun の API は呼ばない（`main/` で使い、段階 6 でつなぐ）。
- テストの訳し方は段階 2 と同じ（`.claude/rules/ts-domain.md` の「テスト」。Go の `TestXxx` 1 つに `describe("TestXxx")` 1 つ、表の行と `t.Run` は `test`）。git を使うテストは Go と同じく一時ディレクトリに本物のリポを作る。`gh` は Go と同じく偽の実行（差し替えられる `run`）で確かめる。
- 各タスクの報告に、Go のテスト関数と TS の `describe` の対応表を入れる。

## Review Focus

1. パスに空白・日本語・`'` を含むリポや worktree → git の操作が同じに動く（引数をシェルに通さないため。T2 で、空白と日本語を含むディレクトリのリポでテストを 1 つ足す）。
2. git や gh が長く止まる・取り消される → `signal` で子のプロセスごと止まり、Promise が取り消しのエラーで終わる（T1 の `run` で、`sleep` を流して取り消すテストを足す）。
3. 書いている途中でアプリが落ちる → `state.json` が半端な中身にならない（T5。一時ファイルから rename する。書き込みの関数を途中で失敗させ、前の中身が残るテストを足す）。
4. 壊れた `state.json` → `NotFoundError` ではないエラーで止まり、黙って空の状態として始めない（T5。Go のテストを訳せば押さえられる）。
5. Windows → パスの区切り、`%APPDATA%` と `%LOCALAPPDATA%`、`.exe` の探し方が Go と同じ（各タスクの `skipIf` のテストを CI の Windows で通す）。

---

### Task 1: 基礎（コマンドの起動、置き場所、ログ）と決まり

**Files:**
- Create: `backend/src/infra/proc/proc.ts` とテスト
- Create: `backend/src/infra/config/config.ts` とテスト（Go の `internal/config/*_test.go` の訳）
- Create: `backend/src/infra/logfile/logfile.ts` とテスト（Go の `internal/infra/logfile/*_test.go` の訳）
- Create: `backend/src/layers.test.ts`
- Create: `.claude/rules/ts-infra.md`

**Interfaces:**
- Produces: `run(cmd: string, args: readonly string[], opts?: { cwd?: string; env?: Readonly<Record<string, string>>; stdin?: string; signal?: AbortSignal }): Promise<{ code: number; stdout: string; stderr: string }>`（終了コードが 0 でなくても投げない。起動できなかったとき・取り消されたときは投げる）。T2〜T5 はこれだけで外のコマンドを流す。
- Produces: `config` の、Go の `AppSupportDir` / `LogDir` に当たる関数（同じ名前の規則で `appSupportDir()` / `logDir()`）。`fspath.Abs` を返す。
- Produces: `logfile.open` に当たる関数（Go と同じ役目。ログのファイルを開いて書き込み先を返す）

- [ ] **Step 1: 層のテストを書く**

`layers.test.ts`: `backend/src/` の下の `.test.ts` 以外の `.ts` の import を読み（`domain/boundary.test.ts` の `specifiers()` を使い回す）、次を確かめる。外れたらファイル名と行を出して落とす。
- `app/` の中から指せるのは `app/` と `domain/` だけ（`import type` も含む）
- `infra/` の中から指せるのは `infra/`・`app/`・`domain/`・`node:` のモジュール・npm のパッケージ
- `main/` の外から `main/` を指さない

- [ ] **Step 2: Go のテストを訳し、`run` のテストを書き、落ちることを確かめる**

`run` のテスト: 終了コードと標準出力・標準エラーが取れる、引数の空白と `'` と日本語がそのまま渡る（`node -e` か `sh -c 'printf %s "$1"'` などで受けた値を返す。Windows では `cmd` を使わない形にする）、`cwd` と `env` が効く、無いコマンドは投げる、Review Focus 2（長く止まるコマンドを `AbortController` で止めると、Promise が投げ、子のプロセスが残らない）。

Run: `mise run ts:test`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: 実装する**（`config` と `logfile` は Go の本体を訳す。ディレクトリの名前は `dev.kukv.tsumugi`）

- [ ] **Step 4: 決まりを書く**

`.claude/rules/ts-infra.md`: 先頭に `paths: ["backend/src/infra/**/*.ts", "backend/src/app/**/*.ts"]` の frontmatter を付け、Global Constraints のうち書き方の決まり（配置と OS の分け方、層、境界の型の写し方と `implements`、非同期と `signal`、外のコマンドは `run` だけ、エラーの包み方、文字列、保存の形式と原子的な書き込み、テストの訳し方）を、`.claude/rules/ts-domain.md` と同じ形で書く。`go-architecture.md` と `error-handling.md` の中身は写さず指す。

- [ ] **Step 5: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）

- [ ] **Step 6: Commit**（`git commit -m "feat: TS 版の infra の基礎(コマンドの起動、置き場所、ログ)を足す"`）

---

### Task 2: `git`

**Files:**
- Create: `backend/src/infra/git/{git,outcome}.ts` とテスト（Go の `internal/infra/git/*_test.go` の訳。`git_unix_test.go` は `skipIf(win32)`）
- Create: `backend/src/app/task/git.ts`（Go の `internal/app/task/git.go` の interface）、`backend/src/app/outcome/` の `Git` の interface（Go の `internal/app/outcome/service.go` から interface だけ）

**Interfaces:**
- Consumes: T1 の `run`、domain の `fspath`・`branch`・`task`・`outcome`
- Produces: `Git`（`implements` `app/task` の `Git` と `app/outcome` の `Git`）。メソッドは Go と同じ名前の規則（`fetch`、`defaultBranch`、`remoteBranches`、`branchExists`、`addDetachedWorktree`、`switchCreate`、`undoSwitchCreate`、`detach`、`dirtiness`、`branchDirtiness`、`removeWorktree`、`pruneWorktrees`、`deleteBranchIfMerged`、`changes`、`commitSubjects`、`push`）

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**

Review Focus 1: 空白と日本語を含むディレクトリ（`作業 dir/app`）にリポを作り、`addDetachedWorktree` → `switchCreate` → `dirtiness` が通るテストを足す。

Run: `mise run ts:test` / Expected: FAIL

- [ ] **Step 2: 実装する**（Go の本体を訳す。デフォルトブランチを gh に聞く処理も Go と同じく差し替えられる形にする）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の infra に git を移す"`）

---

### Task 3: `github`、`ghq`、`reposcan`、`shellenv`

**Files:**
- Create: `backend/src/infra/{github/{github,remote},ghq/ghq,reposcan/reposcan,shellenv/shellenv}.ts` とテスト（Go の各 `*_test.go` の訳。`shellenv_windows.go` は `shellenv.ts` の中で `process.platform` で分ける）
- Create: `backend/src/app/outcome/` の `GitHub` の interface、`backend/src/app/workspace/` の `RepoScanner` の interface（Go から interface だけ）

**Interfaces:**
- Consumes: T1 の `run`、domain の `outcome`・`branch`・`repo`・`fspath`
- Produces: `GitHub`（`pullRequests`、`createPullRequest` ほか。`implements` `app/outcome` の `GitHub`）、`Ghq.root`、`Scanner`（`implements` `app/workspace` の `RepoScanner`。`count` も）、`shellenv.import`（Go の `Import`。予約語にならない名前にする。例 `importEnv`）

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）
- [ ] **Step 2: 実装する**（Go の本体を訳す。`shellenv` は Go と同じく、ログインシェルの環境変数を読んで今のプロセスの環境に足す。Windows では何もしない）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の infra に gh・ghq・リポの探し方・ログインシェルの環境変数を移す"`）

---

### Task 4: `workspacedir`

**Files:**
- Create: `backend/src/infra/workspacedir/workspacedir.ts` とテスト（Go の `internal/infra/workspacedir/*_test.go` の訳）
- Create: `backend/src/app/workspace/`・`backend/src/app/task/`・`backend/src/app/settings/` の `Dirs` の interface（Go から interface だけ）

**Interfaces:**
- Consumes: domain の `fspath`・`workspace`・`task`・`repo`
- Produces: `Dirs`（`implements` 3 つの `Dirs`）と `scan`（Go の `workspacedir.Scan`）

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）
- [ ] **Step 2: 実装する**（Go の本体を訳す。シンボリックリンクの作り方と、Windows でのリンクの扱いは Go と同じにする）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の infra にワークスペースのディレクトリを移す"`）

---

### Task 5: `filestore`（保存）

**Files:**
- Create: `backend/src/infra/filestore/{store,workspace,task,settings,timeline,outbox,commands}.ts` とテスト（Go の `internal/infra/filestore/*_test.go` のうち `migrate_test.go` を除くものの訳。`testdata/` で要るものは `backend/src/infra/filestore/testdata/` に写す）
- Create: `backend/src/app/{workspace,task,settings,session}/` の `Repository` などの interface（Go の `internal/app/*/repository.go` ほかから interface だけ。`go-architecture.md` の表で filestore が実装すると書かれているもの全部: `workspace.Repository`、`task.Repository`、`settings.Repository`、`session.TimelineRepository`、`session.CommandStore`、`task.WorkspaceFinder`、`session.AgentStore`、`task.TimelineDeleter`、`task.OutboxDeleter`、`workspace.SettingsReader`、`orchestration.Tasks`、`orchestration.Timeline`、`outcome.Tasks`、`attention.Tasks`）

**Interfaces:**
- Consumes: domain のすべて、T1 の `config`
- Produces: `Store`（`workspaces()`、`tasks()`、`settings()`、`timeline()`、`commands()` ほか Go と同じ）と、それぞれが `implements` する上の interface

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**

Review Focus 3: `state.json` を書く関数で、一時ファイルを書いたあと rename の前に失敗させる（書き込みの関数を差し替えられる形にするか、書き込み先を読み取り専用にする）と、前の中身がそのまま読めるテストを足す。Go の `migrate.go` に頼るテスト（前の版の行を読むもの）は訳さず、報告に名前を挙げる。

Run: `mise run ts:test` / Expected: FAIL

- [ ] **Step 2: 実装する**（Go の本体を訳す。`xxxRow` は非公開の型にし、読むときに domain の `newXxx` / `parseXxx` で検証して戻す）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: 訳し残しが無いことを確かめる**

Run: Go 側 `for d in internal/config internal/infra/{filestore,ghq,git,github,logfile,reposcan,shellenv,workspacedir}; do grep -rh '^func Test' $d; done | grep -v -f <(grep -h '^func Test' internal/infra/filestore/migrate_test.go) | wc -l` と、TS 側 `grep -rhoE '^describe\("Test[A-Za-z0-9_]+' backend/src/infra | sort -u | wc -l`
Expected: 2 つの数が同じ（違えば、どの Go のテストが訳されていないか、なぜかを報告に書く）

- [ ] **Step 5: Commit**（`git commit -m "feat: TS 版の infra に保存を移す"`）
