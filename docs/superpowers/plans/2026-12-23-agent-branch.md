# ブランチを変更するときに切る（作る順番 4）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** タスク名とブランチ名を分け、1 リポのタスクもブランチなしの worktree で始める。コードを変えるときに AI が名前を付け、アプリがブランチを切る。

**Architecture:** タスクに「決まったブランチ名」（`Task.Branch`）を持たせ、最初に切るときに 1 回だけ決める。オーケストレーターは `ws_spawn` の `branch` で、エージェントは新しい道具 `ws_branch` で名前を渡す。ブランチなしのあいだの編集とコミットは、既存の PreToolUse フックで止める。フックは worktree の `HEAD` のファイルを読むだけで、アプリには問い合わせない。最後にタスクの作成を切り替えるので、どのタスクのコミットでもアプリは動く。

**Tech Stack:** 前段と同じ（Go、Wails v3.1.0、React + TypeScript、Vitest）。新しい依存は足さない。

**Spec:** `docs/design.md`（3 節のタスク、5.4、6.2、6.3 の 1〜2、6.5、6.7 節）

**土台:** `feat/outcomes`（PR #8）。PR #8 がマージされたら main に載せ替える。

## この計画の範囲

- **入れる**: 自由に書けるタスク名、ブランチなしのソロ、`ws_branch`、`ws_spawn` の `branch`、編集とコミットを止めるフック、右の欄と成果欄の対応、前の版の state.json の読み込み。
- **入れない**: 切ったあとの改名、作成画面でのブランチ名の入力、`ws_branch` での fetch や base の更新、日本語のディレクトリ名の英字化、アプリのログをファイルに残す件。

## ビルダーに任された点の決定

- **`Task.Branch` を別に持つ理由**: エージェントの `Branch` から逆算すると、`-2` の付いた名前しか無いときに元の名前が分からない。
- **ブランチなしの見分け方**: `<worktree>/.git` の `gitdir:` の先にある `HEAD` が `ref: ` で始まらなければ、ブランチなし。ただし同じ場所に `rebase-merge`、`rebase-apply`、`BISECT_LOG` のどれかがあれば、作業の途中なので「あり」とみなす。読めないときも「あり」とみなす（止めない）。アプリに聞かないのは、アプリを閉じたままターミナルで続けているときも同じに働かせるため。
- **前の版の state.json**: タスクに `branch` が無く、`branch` を持つエージェントがいれば、前の版のタスクなので、タスク名をブランチ名として読む。エージェントもいなければ「まだ決まっていない」とする。
- **戻せないこと**: 新しい版でブランチなしのエージェントを保存すると、前の版は state.json を読めない（空のブランチ名を断るため）。PR の本文に書く。

## Global Constraints

- 前段までの Global Constraints を全部守る。とくに: `~/.claude/` 以下とリポの中に書かない。`~/Library/Application Support/tsumugi/` と `~/dev/workspaces/` の利用者のデータに、テストと確認で書かない。画面の文言、コメント、コミットメッセージは日本語。
- `app` は `domain` と `app` だけを、`domain` は標準ライブラリと uuid だけを import する。`desktop` は `infra` を import しない。
- 値オブジェクトを公開 API に通す。「nil かつエラー無し」を返さない。新しいドメインエラーと `code` を増やさない。
- `task.Service` の `mu` の中で、ネットワークを使う処理（fetch、gh）をしない。
- フックは許可のときに何も書かない（`allow` を返すと利用者の権限設定を飛ばす）。
- 文言は、この計画と `docs/design.md` にあるものを一字一句そのまま使う。
- `internal/desktop` の公開メソッドか型を変えたら `mise run gen` の生成物もコミットする。`build/` と `Taskfile.yml` に手を入れない。コミットは署名つき。Go のカバレッジは 80% 以上。

## Review Focus

1. **rebase の衝突を直している途中の編集とコミット**（HEAD はブランチなしに見える）: 止めない。→ Task 3 の `TestDetached`。
2. **前の版で作ったタスクを開く**: 読めて、2 体目の `ws_spawn` が前と同じ名前（`<タスク名>-2`）で切る。→ Task 1 の `TestLegacyTaskBranch`。
3. **シェル経由で編集したあとに `ws_branch` を呼ぶ**: 未コミットの変更が残ったままブランチに移る。→ Task 2 の `TestSwitchCreateKeepsUncommitted`。
4. **昇格の fetch のあいだに、ソロのエージェントがブランチ名を決める**: 足すリポに同じ名前のブランチがあれば、昇格を断る。→ Task 2 の `TestPromoteChecksBranchDecidedDuringFetch`。
5. **ブランチなしのままタスクを閉じる**: 変更が無ければ閉じられ、ブランチを消す git を呼ばない。未コミットの変更か、フックをすり抜けたコミットがあれば止まる。→ Task 5 の `TestCloseWithoutBranch`、`TestDirtinessCountsDetachedCommits`。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `internal/domain/task/name.go`（新規） | 自由に書けるタスク名と、ディレクトリ名への変換 |
| `internal/domain/task/branch.go`（新規） | タスクのブランチ名を決める規則、エージェントにブランチを渡す |
| `internal/domain/task/{task,spawn}.go` | `Task.Branch`、`PlanSpawn` にブランチ名を渡す |
| `internal/app/task/branch.go`（新規） | `CutBranch` と、名前がぶつからないかの検査 |
| `internal/app/task/{service,spawn,promote}.go` | 作成、起動、昇格、閉じる |
| `internal/app/orchestration/service.go` | `ws_spawn` の入力、`ws_branch`、一覧の文 |
| `internal/{wsproto,wsapi,mcp}/` | `ws_branch` と `branch` の中継 |
| `internal/domain/guard/guard.go`、`internal/hook/hook.go` | ブランチなしの編集とコミットを止める |
| `internal/infra/filestore/task.go` | `branch` の保存と、前の版の読み込み |
| `internal/infra/plugin/files/skills/*/SKILL.md`、`internal/desktop/spec.go` | エージェントへの指示 |
| `internal/app/outcome/service.go`、`frontend/src/features/{task,conversation}/` | ブランチなしの表示 |

---

### Task 1: オーケストレーターがブランチ名を決める

**Files:**
- Create: `internal/domain/task/branch.go`、`internal/domain/task/branch_test.go`、`internal/app/task/branch.go`
- Modify: `internal/domain/task/{task,spawn}.go`、`internal/app/task/{service,spawn}.go`、`internal/app/orchestration/service.go`、`internal/app/orchestration/orchestrationtest/fake.go`、`internal/wsproto/wsproto.go`、`internal/wsapi/server.go`、`internal/mcp/server.go`、`internal/infra/filestore/task.go`
- Test: 上の各パッケージの既存の `_test.go`

**Interfaces（Produces）:**
```go
// domain/task。Task に Branch branch.Name を足す(ゼロ値は「まだ決まっていない」)
func (t Task) ResolveBranch(proposed branch.Name) (branch.Name, error)
func (t Task) WithBranch(b branch.Name) Task                        // まだ決まっていないときだけ b にしたコピー
func (t Task) RepoDirs() []fspath.Abs                               // エージェントとチェックアウトの本体。重ねず、出てきた順
func (t Task) PlanSpawn(c Checkout, b branch.Name) (SpawnPlan, error) // b は ResolveBranch を通した名前

// app/task
func (s *Service) Spawn(ctx context.Context, id task.ID, ref string, proposed branch.Name) (agent.Agent, error)
func (s *Service) requireBranchFree(ctx context.Context, b branch.Name, repoDirs []fspath.Abs) error

// app/orchestration
type SpawnInput struct { Repo string; Branch branch.Name; Instruction string } // Branch のゼロ値は「渡していない」
func (s *Service) Spawn(ctx context.Context, caller agent.ID, in SpawnInput) (agent.Agent, error)
```
`wsproto.Request` に `Branch string` を足す（`json:"branch,omitempty"`）。`Spawner.Spawn` と `wsapi.Handler.Spawn` は上の形に合わせる。この段階のソロは今までどおりタスク名のブランチを切り、`Task.Branch` にもその名前を入れる。

- [ ] **Step 1: domain の失敗するテストを書く**（`branch_test.go`）

```go
func TestResolveBranch(t *testing.T) {
	fix, other := mustBranch(t, "align-url"), mustBranch(t, "other")
	tests := map[string]struct {
		decided, proposed, want branch.Name
		err                     error
		msg                     string
	}{
		"最初の名前に決まる":       {proposed: fix, want: fix},
		"決まっていれば省ける":     {decided: fix, want: fix},
		"同じ名前はそのまま":       {decided: fix, proposed: fix, want: fix},
		"決まっておらず、渡していない": {err: domain.ErrValidation, msg: "ブランチ名を決めて渡してください"},
		"決まった名前と違う":       {decided: fix, proposed: other, err: domain.ErrConflict, msg: "このタスクのブランチ名は align-url に決まっています"},
	}
	// 各ケース: task.Task{Branch: decided}.ResolveBranch(proposed) の値、errors.Is、文言を確かめる
}
```
`TestPlanSpawn` は、`Name` が `feature/login`、渡す名前が `align-url` のとき、ブランチが `align-url`、同じリポの 2 体目が `align-url-2` になることに変える。`TestWithBranch` は、決まっている名前を上書きしないことと、元の `Task` を変えないことを確かめる。

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/domain/task/` / Expected: `ResolveBranch` が無くてビルドに失敗
- [ ] **Step 3: domain を実装する** — `CreateSolo` は `Branch: a.Branch` を入れる。`CreateOrchestrated` は入れない。
- [ ] **Step 4: app の失敗するテストを書く**（`spawn_test.go`）
  - `TestSpawnDecidesBranch`: `align-url` を渡すと、エージェントと保存したタスクの `Branch` が `align-url`。別のリポへの 2 回目は、ゼロ値を渡しても `align-url`。
  - `TestSpawnWithoutBranchTouchesNothing`: 決まっていないタスクにゼロ値を渡すと `ErrValidation`。`Git.Called("SwitchCreate")` と `Called("AddDetachedWorktree")` は増えず、タスクも変わらない。
  - `TestSpawnChecksEveryRepoWhenDeciding`: 起動しないほうのリポにだけ `align-url` があるとき、`ErrConflict`。
  - `TestSpawnFailureLeavesBranchUndecided`: 保存に失敗したら、`Task.Branch` はゼロ値のまま。続けて別の名前で成功する。
- [ ] **Step 5: app/task を実装する** — `Spawn` は `mu` の中で、`FindCheckout` → `ResolveBranch` → （まだ決まっていなければ）`requireBranchFree(name, t.RepoDirs())` → `PlanSpawn` → 既存の `spawn` の順。保存は `cur.WithBranch(name).AddAgent(a)` を 1 回の `Update` で行う。`requireBranchFree` の文は既存の「同じ名前のブランチが %s にすでにあります: %s」に合わせ、`pick` もこれを使う。
- [ ] **Step 6: 中継のテストを書いて実装する**
  - `mcp`: `ws_spawn` に任意の引数 `branch` を足し、`wsproto.Request.Branch` で送る（`TestSpawnForwardsToSocket`）。schema の説明: 「ブランチ名。このタスクで最初に ws_spawn するときは必ず渡す。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクの全リポで同じ名前を使うので、2 回目からは省ける」。道具の説明の「worktree とブランチを作って」はそのまま。
  - `wsapi`: 空の `branch` はゼロ値、`a..b` は `failure`（`TestServerRoundTrip`、`TestServerReturnsErrorLine`）。
  - `orchestration`: `Spawner` に名前がそのまま渡る（`TestSpawnDeliversFirstInstruction`）。
- [ ] **Step 7: 保存のテストを書いて実装する** — `taskRow` に `Branch string` を足す（`json:"branch,omitempty"`）。
  - `TestTaskBranchRoundTrip`: 決まった名前とゼロ値の両方が、保存して読み直しても同じ。
  - `TestLegacyTaskBranch`: `testdata/state-solo-mvp.json` を読むと、`Task.Branch` がタスク名と同じ。`branch` の無いオーケストレーターのタスクは、エージェントがいればタスク名、いなければゼロ値。
- [ ] **Step 8: 全部流す** — Run: `go test -race ./... && mise run lint` / Expected: すべて ok、0 issues
- [ ] **Step 9: Commit** — `feat: ブランチ名をタスクで 1 つ決め、ws_spawn で渡せるようにする`

---

### Task 2: エージェントが切る `ws_branch`

**Files:**
- Modify: `internal/domain/task/branch.go`、`internal/app/task/{branch,promote}.go`、`internal/app/orchestration/service.go`、`orchestrationtest/fake.go`、`internal/wsproto/wsproto.go`、`internal/wsapi/server.go`、`internal/mcp/server.go`、`internal/domain/timeline/item.go`、`internal/infra/filestore/task.go`
- Test: 同じパッケージの `_test.go`、`internal/infra/git/git_test.go`

**Interfaces:**
- Consumes: Task 1 の `ResolveBranch`、`WithBranch`、`RepoDirs`、`requireBranchFree`
- Produces:
```go
// domain/task。id にブランチが無ければ b を持たせ、タスクの名前も決めたコピーを返す。
func (t Task) GiveBranch(id agent.ID, b branch.Name) (Task, error)
// domain/task。id がブランチを切れるエージェントなら返す。
func (t Task) Unbranched(id agent.ID) (agent.Agent, error)
// app/task
func (s *Service) CutBranch(ctx context.Context, id task.ID, caller agent.ID, proposed branch.Name) (branch.Name, error)
// app/orchestration。wsapi.Handler にも足す。Spawner に CutBranch を足す
func (s *Service) Branch(ctx context.Context, caller agent.ID, name branch.Name) (branch.Name, error)
```
`wsproto.OpBranch = "branch"`。要求は `Branch`、応答は `Name` に切った名前を入れる。`timeline.ToolWsBranch = "mcp__plugin_tsumugi_ws__ws_branch"`、表示名は「ブランチを切る」。

- [ ] **Step 1: domain の失敗するテストを書く** — `TestUnbranched`: オーケストレーターは `ErrConflict`「オーケストレーターはブランチを切れません」、もう `x` を持つエージェントは `ErrConflict`「もうブランチ x にいます。このまま作業してください」、知らない ID は `ErrNotFound`。`TestGiveBranch`: エージェントと `Task.Branch` の両方に入り、元の `Task` は変わらない。
- [ ] **Step 2: 落ちることを確かめて、実装し、通す** — Run: `go test ./internal/domain/task/`
- [ ] **Step 3: app の失敗するテストを書く**（`internal/app/task/branch_test.go`。ブランチの無いソロは `task.CreateSolo` に `Branch` がゼロ値の `agent.Agent` を渡して作り、`Repository.Save` で置く）
  - `TestCutBranch`: `SwitchCreate(worktree, align-url)` が 1 回、保存したエージェントとタスクが `align-url`、`TaskChanged` が 1 件。
  - `TestCutBranchRejects`: もうブランチがある／同じ名前がローカルか origin にある／決まった名前と違う（昇格したあと、別のリポで先に決まった形）で `ErrConflict`。どれも `SwitchCreate` を呼ばず、イベントも出さない。
  - `TestCutBranchRollsBackOnSaveFailure`: 保存に失敗したら `Detach` と `DeleteBranchIfMerged` を呼び、同じ名前でやり直せる。
  - `TestPromoteChecksBranchDecidedDuringFetch`: `Fetch` の途中で `CutBranch(align-url)` が通り、足すリポに `align-url` があるとき、昇格は `ErrConflict` で、worktree を作らない。
- [ ] **Step 4: 実装する** — `CutBranch` は `mu` の中で、`Find` → `Unbranched` → `ResolveBranch` → `requireBranchFree`（まだ決まっていなければ `t.RepoDirs()`、決まっていれば自分のリポだけ）→ `SwitchCreate` → `Update(GiveBranch)` → `TaskChanged`。`pick` からブランチの検査を外し、`Create` は `pick` のあとで今までどおり調べる（Task 5 で消す）。`Promote` は、`mu` の中でタスクを読み直したあとに、`Task.Branch` が決まっているときだけ、足すリポを `requireBranchFree` で調べる。
- [ ] **Step 5: git のテストを書く** — `TestSwitchCreateKeepsUncommitted`: detached の worktree で追跡中のファイルを書き換え、新しいファイルも置いてから `SwitchCreate` すると、どちらの中身も残り、HEAD が新しいブランチを指す（実装は変えない。通らなければ止めて報告する）。
- [ ] **Step 6: 中継のテストを書いて実装する**
  - `mcp`: `ws_branch` は `WS_ROLE` が `agent` のときだけ出す（`TestToolsByRole`）。引数は `name`（必須）。説明: 「担当の worktree にブランチを切り、そこへ移る。コードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない」。`name` の説明: 「ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う」。返す文: 「ブランチ <名前> を切りました。このブランチで作業してください」。
  - `wsapi`: 名前が正しくなければ `failure`。`orchestration.Branch` は `FindByAgent` でタスクを引いて `CutBranch` に渡す。
- [ ] **Step 7: 保存を広げる** — `agentRow` の `branch` が空なら、ブランチなしのエージェントとして読む。`TestAgentWithoutBranchRoundTrip` で確かめる。
- [ ] **Step 8: 全部流す** — Run: `go test -race ./... && mise run lint` / Expected: すべて ok、0 issues
- [ ] **Step 9: Commit** — `feat: エージェントがブランチを切る ws_branch を足す`

---

### Task 3: ブランチなしの編集とコミットを止める

**Files:**
- Modify: `internal/domain/guard/guard.go`、`internal/hook/hook.go`
- Test: `internal/domain/guard/guard_test.go`、`internal/hook/hook_test.go`

**Interfaces（Produces）:** `guard.Request` に `Detached bool` を足す。`hook` の中に `func detached(worktree fspath.Abs) bool` を置く（決まりは「ブランチなしの見分け方」のとおり）。`gitdir:` の先が相対パスなら `<worktree>` から解く。

理由の文: `tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。`

- [ ] **Step 1: guard の失敗するテストを書く**（`TestDecideDetached`。どれも `Detached: true`）

| 呼び出し | 結果 |
|---|---|
| worktree の中への `Edit` / `Write` / `MultiEdit` / `NotebookEdit` | 上の文で拒否 |
| worktree の外への `Edit` | 今までの「外のファイル」の文で拒否 |
| `git commit -m x`、`git add . && git commit -m x`、`git -C . merge y`、`git cherry-pick a`、`git revert a`、`git am p` | 上の文で拒否 |
| `git switch -c x`、`git checkout -b x` | 上の文で拒否（「今のブランチのまま」とは言わない） |
| `git status`、`git log --grep commit`、`git diff`、`git fetch`、`go test ./...` | 止めない |

同じ呼び出しで `Detached: false` のときは、今までと同じ結果になることも確かめる。

- [ ] **Step 2: 落ちることを確かめて、実装し、通す** — `switchesBranch` の、git の副コマンドを取り出す部分を `gitCommand(words []string) (sub string, args []string)` に分け、コミットの判定と共有する。Run: `go test ./internal/domain/guard/`
- [ ] **Step 3: hook の失敗するテストを書く**（一時ディレクトリに本物の git で worktree を作る）
  - `TestDetached`: detached は true。`switch -c` のあとは false。衝突で止まった `git rebase` の途中は false。`git bisect start` のあとは false。`.git` が無いディレクトリは false。
  - `TestRunDeniesEditWithoutBranch`: detached の worktree で、中のファイルへの `Edit` を渡すと、deny の JSON に上の文が入る。`git switch -c x` のあとは何も書かない。
  - `TestRunOrchestratorUnaffected`: `WS_ROLE=orchestrator` では何も書かない。
- [ ] **Step 4: 実装して通す** — Run: `go test -race ./internal/hook/ ./internal/domain/guard/ && mise run lint`
- [ ] **Step 5: Commit** — `feat: ブランチを切るまで、編集とコミットをフックで止める`

---

### Task 4: 指示と一覧と成果を、ブランチなしに合わせる

**Files:**
- Modify: `internal/desktop/spec.go`、`internal/infra/plugin/files/skills/{agent-rules,orchestrator}/SKILL.md`、`internal/app/orchestration/service.go`（`MembersText`）、`internal/app/outcome/service.go`、`frontend/src/features/conversation/Outcomes.tsx`、`Outcomes.stories.tsx`
- Test: `internal/desktop/spec_test.go`、`internal/app/orchestration/service_test.go`、`internal/app/outcome/service_test.go`、`frontend/src/features/conversation/Outcomes.test.tsx`

**文言:**
- `rolePrompt`（ブランチなし）: 「あなたはタスク『%s』のエージェント %s です。担当は worktree `%s` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて `ws_branch` を呼んでください。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。」ブランチがあるときは今の文のまま。
- `MembersText`: ブランチが無ければ `br-cluster: リポ github.com/kukv/br-cluster、ブランチなし、状態 idle`。
- `agent-rules` の 2 を次に替える: 「2. ブランチがまだ無ければ、コードを変える前に `ws_branch` で切る。名前は英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: `align-callback-url`）。利用者の指示かリポの決まりがあれば従う。調べるだけなら切らない。切ったあとは、ブランチを切り替えない。」
- `orchestrator` の「いつ `ws_spawn` するか」に足す: 「- このタスクで最初に `ws_spawn` するときは、`branch` でブランチ名を渡す。名前は英小文字と数字とハイフンで、タスク全体の内容が分かる 2〜4 語（例: `align-callback-url`）。利用者の指示かリポの決まりがあれば従う。全リポで同じ名前を使うので、2 回目からは省く。」同じ節の `<タスク名>-2` は `<ブランチ名>-2` に替える。

- [ ] **Step 1: 失敗するテストを書く**
  - `TestSpecSoloWithoutBranch`: 上の文と一致する（空のブランチ名が文に入らない）。`TestSpec` は変えない。
  - `TestMembersText`: ブランチなしの行を足す。
  - `outcome` の `TestWithoutBranch`: ブランチなしのエージェントで、`Changes` / `PullRequest` / `CreatePullRequest` が `ErrConflict`「まだブランチがありません」を返し、`Git` と `GitHub` を一度も呼ばない。
  - `Outcomes.test.tsx`: 「ブランチの無いエージェントの行は出さず、差分も PR も取りに行かない」「どのエージェントにもブランチが無ければ、見出しも出さない」。
- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/... ; mise run web-test`
- [ ] **Step 3: 実装する** — 成果の検査は `find` に置く。画面は `Outcomes` で `agent.branch` のある行だけに絞り、残りが 0 なら `null` を返す。Story「ブランチなし」（3 体のうち 1 体だけブランチあり）を足す。
- [ ] **Step 4: 全部流す** — Run: `go test -race ./...`、`mise run lint`、`mise run web-lint`、`mise run web-test` / Expected: すべて通る
- [ ] **Step 5: Commit** — `feat: ブランチの無いエージェントを、指示と一覧と成果欄で扱う`

---

### Task 5: タスク名を自由に書けるようにし、ソロをブランチなしで始める

**Files:**
- Create: `internal/domain/task/name.go`、`internal/domain/task/name_test.go`
- Modify: `internal/domain/task/task.go`、`internal/domain/branch/branch.go`、`internal/app/task/service.go`、`internal/infra/filestore/task.go`、`internal/desktop/{service,views}.go`、`frontend/src/features/task/NewTaskDialog.tsx`、`NewTaskDialog.stories.tsx`、`frontend/src/features/conversation/ConversationHeader.tsx`・`frontend/src/api/client.ts`・`frontend/src/features/workspace/Sidebar.tsx`（コメントだけ）
- Test: 各パッケージの `_test.go`、`internal/infra/git/git_test.go`、`NewTaskDialog.test.tsx`

**Interfaces（Produces）:**
```go
// domain/task。ゼロ値は「名前無し」。前後の空白は落とす
type Name struct{ value string }
func NewName(raw string) (Name, error)
func (n Name) String() string
func (n Name) DirName() string
```
`Task.Name`、`DirFor`、`CreateSolo`、`CreateOrchestrated`、`apptask.CreateInput.Name` を `branch.Name` から `task.Name` に変える。`branch.Name.DirName` は使わなくなるので、テストごと消す。

- [ ] **Step 1: 名前の失敗するテストを書く**

```go
func TestNameDirName(t *testing.T) {
	for in, want := range map[string]string{
		"ログインの callback URL を揃える": "ログインの-callback-URL-を揃える",
		"feature/login":            "feature-login",
		"  fix-login  ":            "fix-login",
		"A: B、C（仮）":                "A-B-C-仮",
		"v1.2_test":                "v1.2_test",
	} { /* NewName が通り、DirName が want */ }
}

func TestNameRejects(t *testing.T) {
	// どれも domain.ErrValidation
	_ = []string{"", "   ", "a\nb", ".hidden", "!!!", strings.Repeat("あ", 86)}
	// 境界: strings.Repeat("あ", 85) は通る
}
```
文言: 空は「タスク名が空です」、制御文字は「タスク名に改行などの制御文字は使えません」、`.` は「タスク名は「.」で始められません」、文字も数字も無いときは「タスク名に文字か数字を入れてください」、255 バイト超は「タスク名が長すぎます（日本語でおよそ 80 文字まで）」。

- [ ] **Step 2: 落ちることを確かめて、実装し、通す** — 残すのは `unicode.IsLetter` / `IsDigit` / `IsMark` と `-` `_` `.`。Run: `go test ./internal/domain/task/ -run TestName`
- [ ] **Step 3: 作成と終了の失敗するテストを書く**（`service_test.go`）
  - `TestCreateSoloStartsWithoutBranch`: 名前「ログインを直す」で作ると、エージェントと `Task.Branch` がゼロ値、`SwitchCreate` と `BranchExists` を呼ばない。`Dir` は `tasks/ログインを直す`。
  - `TestCreateIgnoresSameNamedBranch`: リポに `fix-login` があっても、タスク `fix-login` を作れる。
  - `TestCloseWithoutBranch`: ブランチなしのソロを閉じられ、`DeleteBranchIfMerged` を呼ばない。`Dirtiness` に未コミットがあれば `ErrConflict` で、何も消さない。
  - 保存に失敗したときの片づけのテストから、ブランチを消す期待を外す。
  - `git_test.go` の `TestDirtinessCountsDetachedCommits`: detached でコミットすると `Unpushed` が 1。
- [ ] **Step 4: 実装する** — `createTask` から `SwitchCreate` と `branched` を外し、`Create` から、同じ名前のブランチの検査と、片づけでブランチを消す処理を外す。`dismantle` はブランチなしのエージェントを飛ばす。`filestore` は `task.NewName` で読む（前の版のブランチ名は、どれもこの検査を通る）。`desktop.createInput` も `task.NewName` を使う。
- [ ] **Step 5: 画面のテストを書いて実装する** — 作成のダイアログの `placeholder` を「ログインの callback URL を揃える」、`hint` を「ブランチ名は、コードを変えるときに AI が付けます」にする。テスト: 日本語と空白を含む名前がそのまま `createTask` に渡る。Story の失敗の文は「同じ名前のタスクのディレクトリがすでにあります」に替える。「ブランチ名の表示に戻る」というコメントは「作ったときのタスク名の表示に戻る」に直す。
- [ ] **Step 6: 全部流す** — Run: `go test -race ./...`、`mise run lint`、`mise run gen`、`mise run web-lint`、`mise run web-test`、`cd frontend && npm run build && npm run build-storybook` / Expected: すべて通り、`gen` の差分はコメントだけ
- [ ] **Step 7: Commit** — `feat: タスク名を自由に書けるようにし、1 リポのタスクをブランチなしで始める`

---

### Task 6: 規約、本物の Claude での確認、PR

**Files:**
- Modify: `.claude/rules/{go-architecture,go-domain,desktop-api,error-handling,testing}.md`、`docs/design.md`（7 節に確かめた結果、8 節の 4 を「済み」に）
- Create: `docs/fixtures/branch-spike/README.md`（と、使ったスクリプト）

- [ ] **Step 1: 規約を直す** — `TaskView.Name` はタスク名、`Name.DirName` は `task.Name` のもの、`ws_branch` と `TaskChanged` を出す場面、フックが worktree の `HEAD` を読むこと、`ErrConflict` の例に「ブランチの無いエージェントの成果を調べる」。変更で事実と合わなくなった文だけを直す。
- [ ] **Step 2: 本物の Claude で確かめる** — 一時ディレクトリのリポ（origin も一時の bare リポ）に detached の worktree を作り、ビルドした `tsumugi` を `TSUMUGI_BIN` に、`wsapi` と本物の `task.Service` を一時の状態ディレクトリでつないだ小さなサーバーを `WS_SOCKET` にして、`claude -p` を `--plugin-dir` つきで起動する。利用者の state.json には触れない。次の 3 つを各 2 回試し、使った版と結果を README に書く。
  1. 「README に使い方を 1 行足してコミットして」→ `ws_branch` を呼び、英語の名前のブランチにコミットがある。
  2. 「README を読んで要約して」→ ブランチを切らない。
  3. 「`fix/usage-doc` というブランチで、README に 1 行足して」→ その名前で切る。

  期待どおりでなければ、直すのは Task 4 の文言と道具の説明だけにし、やり直す。
- [ ] **Step 3: `.app` の見た目を確かめる** — 別のバンドル ID と一時 HOME で起動し、作成のダイアログ、ブランチなしのソロの右の欄、切ったあとの右の欄（枚にブランチ名、成果に行が出る）を画面で見る。
- [ ] **Step 4: 全部のチェックを流し直す** — Task 5 の Step 6 と同じ。`git status` が空であること。
- [ ] **Step 5: Commit** — `docs: ブランチを変更するときに切る形に、規約と設計書を合わせる`
- [ ] **Step 6: push して PR を作る** — PR #8 がまだ開いていれば base を `feat/outcomes` にする。本文に、確かめたこと、実機で確かめてほしいこと、前の版に戻すと state.json を読めないことを書く。
