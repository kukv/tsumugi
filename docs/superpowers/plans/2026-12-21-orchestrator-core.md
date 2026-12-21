# オーケストレーターの中心部分（作る順番 2a）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2 つ以上のリポを選んでタスクを作ると、オーケストレーターが起動する。オーケストレーターは `ws_spawn`、`ws_msg`、`ws_ls` でエージェントを作り、指示し、報告を受けられる。利用者はツリーでオーケストレーターとエージェントの会話を切り替えて見られる。

**Architecture:** オーケストレーターは、タスクが持つ「役割 orchestrator の `agent.Agent`」として表す（`Task.Orchestrator`）。こうすると `session.Manager`、時系列、状態、Publisher、`desktop` のメソッドなど、`agent.ID` で引く仕組みが全部そのまま使える。`ws_*` ツールは、同梱プラグインの MCP サーバー `tsumugi mcp`（アプリ自身の実行ファイル）が出す。MCP サーバーは Unix ソケットでアプリにつなぐ。アプリ側では、新しい入口 `internal/wsapi` がソケットを受け、新しいユースケース `app/orchestration` を呼ぶ。メッセージは宛先の時系列に送り手つきで記録し、ディスクの溜め置き（outbox）を経て CLI に流す（少なくとも 1 回）。

**Tech Stack:** 前段と同じ（Go 1.27.5、Wails v3.1.0、React + TypeScript、TanStack Query、Vitest、golangci-lint）に、`github.com/modelcontextprotocol/go-sdk` v1.9.1（MCP の公式 Go SDK）を足す。

**Spec:** `docs/design.md`（特に 3 節の用語、6.2〜6.7 節、6.9 節、8 節の 2）

**前段の計画:** `docs/superpowers/plans/2026-12-20-solo-mvp.md`（層、ルール、テストの書き方はこれに揃える）

## この計画の範囲

設計書 8 節の 2 を 3 つの計画に分けた（利用者の判断、2026-12-21）。これはその 1 つ目。

- **入れる**: 複数リポのタスクの作成（全リポを detached の worktree で置く）、オーケストレーターの起動と縛り、同梱プラグインの MCP サーバー `ws` と `ws_spawn` / `ws_msg` / `ws_ls`、Unix ソケット、メッセージの溜め置き、利用者がエージェントに直接書いたときのオーケストレーターへの知らせ、上限 5 体、ツリーと会話の切り替え、フック ②（同じタスクのほかの worktree）、スキル `tsumugi:orchestrator`。
- **入れない（2b の計画）**: ソロからの昇格（リポの追加、「エージェントを追加」）。
- **入れない（2c の計画）**: 返事待ちの macOS の通知と Dock のバッジ。
- **入れない（3 段目以降）**: 成果欄、Codex。

## 利用者が決めたこと（2026-12-21）

- **停止中の宛先への `ws_msg`**: その場で `--resume` で起動し直して届ける（利用者が画面から送ったときと同じ）。溜めるのは、ターミナルで操作中の宛先だけ。
- **会話の左右**: そのエージェントへ送った側を右にする。エージェントの会話では、オーケストレーターと利用者の発言が右、エージェントの発言が左。オーケストレーターの会話では、利用者の発言が右、オーケストレーターの発言と各エージェントからの報告が左。発言ごとに「あなた」「オーケストレーター」「エージェント名」の名前を付ける。

## ビルダーに任された点の決定

- **オーケストレーターの持ち方**: `agent.Agent` に `Role`（`agent` / `orchestrator`）を足す。オーケストレーターは名前 `orchestrator`、作業場所（`Worktree`）はタスクのディレクトリ、リポとブランチはゼロ値。`Task.Orchestrator` に持ち、`Task.Agents` にはエージェントだけを入れる。`Task.Agent(id)` と `ReplaceAgent` はオーケストレーターも探す。
- **選んだリポの置き場所**: タスクは選んだリポごとに `Checkout`（名前、リポ、本体、worktree、デフォルトブランチ）を持つ。ソロのタスクは `Checkout` を持たない（前段の state.json と同じ形のまま読める）。
- **名前**: worktree のディレクトリ名とエージェント名は、リポ名 `<name>`。選んだリポの中で名前がぶつかったとき、または `<name>` が `orchestrator` のときは、ぶつかったもの全部を `<owner>-<name>` にする（6.2 節）。同じリポの 2 体目は、名前 `<name>-2`、worktree `<タスク>/<name>-2`、ブランチ `<タスク名>-2`。
- **保存の取り合い**: タスクを読んでから書き戻す更新は、全部 `TaskRepository.Update(ctx, id, fn)` を通す（store の mutex の中で読み、fn を当て、保存する）。前段の `saveSession` もこれに切り替える。2 体以上の pump と `ws_spawn` が同時に書いても、更新が失われないようにするため。
- **メッセージの溜め置き**: `state.json` の `outbox`（エージェント ID → 未配達の記録の列）。宛先に届けるときは、まず宛先の時系列に記録し、outbox に積み、宛先がターミナルで操作中でなければ起動して先頭から流し、1 件流すごとに outbox から外す。起動したとき（利用者が送ったとき、`ws_msg`、「アプリに戻す」）にも溜まっている分を先に流す。
- **CLI に流す文**: 時系列には本文と送り手（`From`）、宛先（`To`）を分けて持つ。CLI に流すときだけ `［br-cluster より］本文` や `［あなた → br-cluster］本文` の形にする（`timeline.Event.Prompt()`）。
- **ソケット**: `~/Library/Application Support/tsumugi/ws.sock`（パーミッション 0600。起動時に残骸を消す）。1 回の接続で JSON を 1 行送り、JSON を 1 行受け取る。呼び出し元は環境変数の `WS_AGENT_ID` で名乗り、役割はアプリが自分の記録から引く（`WS_ROLE` を信じない）。
- **MCP サーバーの起動**: プラグインの `.mcp.json` は `{"mcpServers":{"ws":{"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]}}}`。`.mcp.json` の中の `${...}` の展開に頼らず、シェルに環境変数を展開させる。Task 1 で動くことを確かめる。
- **`ws_spawn` の待ち方**: worktree とブランチを作り、エージェントのプロセスを起動し、最初の指示を流した時点で、エージェント名を返す（CLI の最初の応答は待たない）。
- **閉じる途中と終了時の再起動を防ぐ**: `Deliver` は停止中の宛先を起動し直すので、タスクを閉じている途中に届いた `ws_msg` がプロセスを起こしてしまう。`Close` は止める前に全員を `Manager.Retire` で「引退」にし（止めて、以後の `Send` と `Deliver` を `ErrConflict`「閉じているタスクです」で断る）、途中で閉じるのをやめたら `Manager.Reinstate` で戻す。アプリの終了時は、ソケットを閉じてから全員を止める。
- **`ws_spawn` を並べて呼ばれたとき**: `task.Service.Spawn` は 1 つの mutex で直列にする（同じチェックアウトや同じ `-2` を 2 つの呼び出しが選び、負けた側の後始末が勝った側の worktree を消すのを防ぐ）。
- **送った側の会話にも、送った文を出す**: 記録は宛先の時系列に入る。送った側の時系列では、`ws_msg` は道具の呼び出し（作業）になる。`timeline.Build` は `ws_msg` の道具の呼び出しを、作業でなく「<送り手> → <宛先>」のメッセージの項目にする。こうすると、エージェントの会話にエージェントの報告が左に出て、オーケストレーターの会話にオーケストレーターの指示が左に出る。
- **画面への知らせ**: `ws_spawn` でエージェントが増えたら `app.TaskChanged` を発行し、Wails のイベント `task:changed` で画面のツリーを取り直させる。
- **役割の指示（初版）**:
  - オーケストレーター: 「あなたはタスク『<タスク名>』のオーケストレーターです。リポは <名前（フルパス）の並び> で、それぞれ `<タスクのディレクトリ>/<名前>` にあります。コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。作業を始める前に `tsumugi:orchestrator` スキルを使ってください。」
  - オーケストレーターのいるタスクのエージェント: ソロの文のあとに「指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。」
  - ソロのエージェント: 前段のまま（`ws_msg` を案内しない）。

## Global Constraints

- 前段の Global Constraints（`docs/superpowers/plans/2026-12-20-solo-mvp.md`）は全部そのまま守る。とくに: `~/.claude/` 以下に書かない、リポの中に書かない、ghq の本体を編集しない、エージェントには `--permission-mode` を渡さない、画面の文言とコメントとコミットメッセージは日本語。
- オーケストレーターだけ次の縛りで起動する（6.4 節。パターンの書き方は Task 1 の結果に合わせる）: `--permission-mode default`、`--disallowedTools` に `Edit` `Write` `NotebookEdit`、`--allowedTools` に `mcp__plugin_tsumugi_ws__*` と `Bash(git status*)` `Bash(git diff*)` `Bash(git log*)` `Bash(git show*)` `Bash(rg *)` `Bash(cat *)` `Bash(ls *)`。書き込みのできるコマンドは許可リストに入れない。
- エージェントにも `--allowedTools` で `mcp__plugin_tsumugi_ws__*` を渡す（6.4 節の基本の起動方法）。
- 子プロセスの環境変数: 全員に `WS_SOCKET`、`WS_TASK_ID`、`WS_AGENT_ID`、`WS_ROLE`（`orchestrator` か `agent`）、`TSUMUGI_BIN`。エージェントだけに `WS_WORKTREE` と `WS_TASK_DIR`。
- `ws_*` の決まり（6.5 節）: エージェントが送れる宛先は `orchestrator` だけ。`ws_spawn` はオーケストレーターだけ。`ws_ls` は誰でも。`ws_msg` は受け付けた時点で返る。エラーは MCP のツールのエラー（`isError: true`）に理由を載せる。
- 1 タスクのエージェントは 5 体まで（オーケストレーターは数えない）。
- Go のカバレッジは 80% 以上（`.octocov.yml`）。`internal/desktop` の公開メソッドや型を変えたら `mise run gen` の生成物もコミットする。新しいパッケージを足したら `.golangci.yml` の depguard と `.claude/rules/go-architecture.md` も直す。
- テストと開発中の確認で、利用者が使っている `~/Library/Application Support/tsumugi/` と `~/dev/workspaces/` に書かない（テストは `t.TempDir()`）。実機の確認（Task 16）は利用者が行う。

## Review Focus

1. **ターミナルで操作中のエージェントへの `ws_msg`**: 失われずに溜まり、「アプリに戻す」で起動し直して流れる。→ Task 6 の `TestDeliverQueuesWhileInTerminal`。
2. **溜まったまま、アプリを再起動する**: outbox は state.json に残り、次に起動したとき、新しいメッセージより先に流れる。→ Task 5 の `TestOutboxSurvivesReopen` と Task 6 の `TestSendFlushesQueuedFirst`。
3. **同じ名前のリポを 2 つ選ぶ**（`bright-room/structure` と `kukv/structure`）: 両方とも `<owner>-<name>` の worktree とエージェント名になり、ぶつからない。→ Task 3 の `TestPlanCheckoutsNameCollision`。
4. **6 体目の `ws_spawn`、知らないリポ、エージェントからの `ws_spawn`**: 何も作らず、理由つきのツールのエラーが返る。→ Task 3 の `TestPlanSpawn`（`FindCheckout` の `ErrNotFound` を含む）、Task 9 の `TestSpawnByAgentIsRejected`、Task 10 の `TestServerReturnsErrorLine`。
5. **2 体の pump と `ws_spawn` が同時にタスクを書く**: セッション ID も新しいエージェントも失われない。→ Task 5 の `TestUpdateIsAtomic` と Task 6 の `TestConcurrentSessionsKeepBoth`（`-race`）。2 つの `ws_spawn` が同時に来ても、別々の worktree になり、互いを消さない → Task 7 の `TestConcurrentSpawns`。
6. **閉じている途中に `ws_msg` が届く**: 閉じかけのタスクのプロセスを起こさない。→ Task 6 の `TestRetiredRefusesDeliver` と Task 7 の `TestCloseRetiresBeforeStopping`。

---

### Task 1: 試作で CLI の振る舞いを確かめる

設計書 7 節で確かめていない 3 点を、本物の claude 2.1.353 で確かめ、結果を残す。後のタスクの引数の形はここで決まる。

**Files:**
- Create: `docs/fixtures/orchestrator-spike/README.md`（結果の記録）
- Create: `docs/fixtures/orchestrator-spike/plugin/`（`.claude-plugin/plugin.json`、`.mcp.json`、`mcp.py`。前段の `plugin-spike` を写して直す）
- Create: `docs/fixtures/orchestrator-spike/run.py`（試作のスクリプト。前段の `drive.py` と同じ作り）

**Interfaces:**
- Produces: README に次の 5 つの答え。Task 8（`Args` の形）、Task 11（`.mcp.json`）、Task 12（許可リスト）が使う。
  1. `.mcp.json` の `"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]` で、起動時の環境変数 `TSUMUGI_BIN` の指すプログラムが MCP サーバーとして動くか。ツール名が `mcp__plugin_tsumugi_ws__<名前>` になるか。
  2. `--allowedTools` と `--disallowedTools` に複数のパターンを渡す形（空白で並べるか、`,` でつなぐか）と、`Bash(git status*)` の書き方で前方一致になるか（ならなければ動く書き方）。
  3. `--permission-mode default` と上の縛りで、`Edit` が拒否され、`git status` は確認なしで動き、`touch x` は `control_request can_use_tool` として届くか。
  4. MCP のツールが 30 秒かかっても、CLI が待つか（`ws_spawn` の待ちの上限の目安）。
  5. `--allowedTools` の `mcp__plugin_tsumugi_ws__*` で、`ws` の道具が確認なしで動くか。オーケストレーターの `--permission-mode default` と、エージェントの普段の許可モード（`--permission-mode` なし）の両方で。

- [ ] **Step 1: 試作のプラグインを作る**

`mcp.py` は stdio の MCP サーバーで、`ws_ping`（30 秒待ってから環境変数 `WS_AGENT_ID` を返す）だけを持つ。`.mcp.json` は上の `/bin/sh` の形。`TSUMUGI_BIN` には `mcp.py` を `python3 -I` で起動する小さなシェルスクリプトを渡す。

- [ ] **Step 2: 一時ディレクトリで claude を動かし、4 点を確かめる**

Run: `python3 -I docs/fixtures/orchestrator-spike/run.py`（作業場所は `mktemp -d` の中の git リポ。`~/dev/workspaces/` と ghq の本体には触れない）
Expected: 5 点それぞれの stream-json の該当行を README に貼れる。

- [ ] **Step 3: README に結果と決めた形を書く**

貼る行からホームディレクトリのパス、利用者の MCP サーバー名、メールアドレスを消す（リポは公開）。1 が動かなければ、代わりの起動方法（プラグインの設置時に `TSUMUGI_BIN` を埋めたラッパーを書くなど）を README に書き、コントローラーに知らせて止まる。

- [ ] **Step 4: Commit**

```bash
git add docs/fixtures/orchestrator-spike
git commit -m "docs: オーケストレーターの縛りと MCP サーバーの起動を試作で確かめる"
```

---

### Task 2: エージェントの役割とブランチの番号

**Files:**
- Modify: `internal/domain/agent/agent.go`
- Modify: `internal/domain/branch/branch.go`
- Modify: `internal/domain/timeline/event.go`（定数 `FromOrchestrator` だけ）
- Test: `internal/domain/agent/agent_test.go`、`internal/domain/branch/branch_test.go`

**Interfaces:**
- Produces:
  - `type Role string`、`const RoleAgent Role = "agent"`、`const RoleOrchestrator Role = "orchestrator"`
  - `func ParseRole(raw string) (Role, error)`（`""` は `RoleAgent`。前段の state.json に役割が無いため）
  - `func (r Role) IsOrchestrator() bool`
  - `Agent` に `Role Role` を足す。`agent.New` は `RoleAgent` を入れる。
  - `func NewOrchestrator(id ID, taskDir fspath.Abs) Agent`（名前 `orchestrator`、`Worktree` は taskDir、リポとブランチはゼロ値）
  - `func OrchestratorName() Name`（`timeline.FromOrchestrator` と同じ文字列）
  - `timeline.FromOrchestrator = "orchestrator"`（timeline は agent を import できないので、文字列の定数を timeline に置き、agent はそれを使う）
  - `func (n branch.Name) Suffixed(i int) (branch.Name, error)`（`<n>-<i>`。`i < 2` は `ErrValidation`）

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestParseRole(t *testing.T) {
	for raw, want := range map[string]agent.Role{"": agent.RoleAgent, "agent": agent.RoleAgent, "orchestrator": agent.RoleOrchestrator} {
		if got, err := agent.ParseRole(raw); err != nil || got != want {
			t.Errorf("ParseRole(%q) = %q, %v", raw, got, err)
		}
	}
	if _, err := agent.ParseRole("boss"); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("err = %v, want ErrValidation", err)
	}
}

func TestNewOrchestrator(t *testing.T) {
	o := agent.NewOrchestrator(agent.NewID(), mustAbs(t, "/ws/a/tasks/x"))
	if !o.Role.IsOrchestrator() || o.Name != agent.OrchestratorName() || o.Worktree.String() != "/ws/a/tasks/x" {
		t.Fatalf("orchestrator = %+v", o)
	}
}

func TestSuffixed(t *testing.T) {
	got, err := mustBranch(t, "feature/login").Suffixed(2)
	if err != nil || got.String() != "feature/login-2" {
		t.Fatalf("Suffixed(2) = %q, %v", got, err)
	}
	if _, err := mustBranch(t, "x").Suffixed(1); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("Suffixed(1) err = %v", err)
	}
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/domain/agent/ ./internal/domain/branch/` / Expected: FAIL（未定義）

- [ ] **Step 3: 上の Produces を実装する**

- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/domain/...` / Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: エージェントに役割を持たせ、オーケストレーターを作れるようにする"`

---

### Task 3: オーケストレーターのいるタスク（domain）

タスクの組み立て、エージェントを増やす計画、宛先の決まり、閉じるときの判定を、すべて `task.Task` に置く。

**Files:**
- Modify: `internal/domain/task/task.go`
- Create: `internal/domain/task/checkout.go`（`Checkout` と `PlanCheckouts`）
- Create: `internal/domain/task/spawn.go`（`PlanSpawn` と `AddAgent`）
- Create: `internal/domain/task/route.go`（`Recipient`、`RequireOrchestrator`、`UserCopyTo`）
- Test: `internal/domain/task/task_test.go`、`checkout_test.go`、`spawn_test.go`、`route_test.go`

**Interfaces:**
- Consumes: Task 2 の `agent.Role`、`agent.NewOrchestrator`、`branch.Name.Suffixed`
- Produces:
  - `const ModeOrchestrated Mode = "orchestrated"`、`func (m Mode) IsOrchestrated() bool`。`ParseMode` は両方を受ける。
  - `const MaxAgents = 5`
  - `type Pick struct { Repo repo.Path; RepoDir fspath.Abs; Base branch.Name }`
  - `type Checkout struct { Name agent.Name; Repo repo.Path; RepoDir fspath.Abs; Worktree fspath.Abs; Base branch.Name }`
  - `func PlanCheckouts(taskDir fspath.Abs, picks []Pick) ([]Checkout, error)`（同じリポが 2 回 → `ErrValidation`。名前の規則は「ビルダーに任された点の決定」）
  - `Task` に `Orchestrator agent.Agent`（ソロではゼロ値）と `Checkouts []Checkout` を足す。
  - `func CreateOrchestrated(id ID, ws workspace.Workspace, name branch.Name, orchestrator agent.Agent, cs []Checkout) Task`
  - `func (t Task) IsOrchestrated() bool`
  - `func (t Task) Members() []agent.Agent`（オーケストレーターがいれば先頭、続けて `Agents`）
  - `Agent(id)` と `ReplaceAgent(a)` はオーケストレーターも対象にする。
  - `type SpawnPlan struct { Name agent.Name; Checkout Checkout; Worktree fspath.Abs; Branch branch.Name; NewWorktree bool }`
  - `func (t Task) FindCheckout(ref string) (Checkout, error)`: ref はチェックアウトの名前（`br-cluster`）かリポのフルパス。どちらでもなければ `ErrNotFound`（「このタスクのリポではありません: <ref>」）。オーケストレーターは役割の指示で名前を知るので、どちらでも引けるようにする。
  - `func (t Task) PlanSpawn(c Checkout) (SpawnPlan, error)`: ソロ → `ErrConflict`、`len(Agents) >= MaxAgents` → `ErrConflict`（「エージェントは 5 体までです」）。そのチェックアウトをまだ誰も使っていなければ、それを使う（`NewWorktree` false、ブランチはタスク名）。使っていれば、使われていない最小の `i ≥ 2` で `<Name>-<i>` の新しい worktree とブランチ `<タスク名>-<i>`。
  - `func (t Task) AddAgent(a agent.Agent) (Task, error)`（上限と名前の重複を確かめたコピーを返す）
  - `func (t Task) RequireOrchestrator(caller agent.ID) error`（オーケストレーターでなければ `ErrConflict`）
  - `func (t Task) Recipient(from agent.ID, to string) (agent.Agent, error)`: ソロ → `ErrConflict`（「ソロのタスクには送り先がありません」）、送り手がエージェントで `to` が `orchestrator` 以外 → `ErrValidation`（「エージェントが送れる宛先は orchestrator だけです」）、オーケストレーターから知らない名前 → `ErrNotFound`、自分宛て → `ErrValidation`。
  - `func (t Task) UserCopyTo(id agent.ID) (agent.Agent, bool)`（オーケストレーターのいるタスクのエージェントなら、知らせる先のオーケストレーターと true）
  - `Blocker` を `{ Name agent.Name; Worktree fspath.Abs; Dirtiness Dirtiness }` に変え、`Blockers` と `RequireClosable` は `map[fspath.Abs]Dirtiness`（worktree ごと）を受ける。調べる worktree は `func (t Task) Worktrees() []Worktree`（`type Worktree struct { Name agent.Name; Dir, RepoDir fspath.Abs; Branch branch.Name }`。エージェントの worktree と、どのエージェントも使っていないチェックアウト。オーケストレーターは含めない）が返す。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPlanCheckoutsNameCollision(t *testing.T) {
	cs, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{
		pick(t, "github.com/bright-room/structure"), pick(t, "github.com/kukv/structure"), pick(t, "github.com/kukv/tsumugi"),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"bright-room-structure", "kukv-structure", "tsumugi"}
	for i, c := range cs {
		if c.Name.String() != want[i] || c.Worktree.String() != "/ws/a/tasks/x/"+want[i] {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
}

func TestPlanCheckoutsRejects(t *testing.T) {
	// 同じリポを 2 回 → ErrValidation。名前が orchestrator のリポは <owner>-orchestrator
}

func TestPlanSpawn(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	p, err := tk.PlanSpawn(mustCheckout(t, tk, "br-cluster"))
	// 1 体目: NewWorktree false、名前 br-cluster、ブランチ = タスク名、worktree = チェックアウト
	tk = addPlanned(t, tk, p)
	p2, _ := tk.PlanSpawn(mustCheckout(t, tk, "github.com/kukv/br-cluster")) // フルパスでも引ける
	// 2 体目: NewWorktree true、名前 br-cluster-2、ブランチ <タスク名>-2、worktree <タスク>/br-cluster-2
	// FindCheckout("nope") → ErrNotFound、5 体いれば → ErrConflict、ソロ → ErrConflict
}

func TestRecipient(t *testing.T) {
	// オーケストレーター → br-cluster: br-cluster を返す
	// br-cluster → orchestrator: オーケストレーターを返す
	// br-cluster → zitadel-tf: ErrValidation（エージェント同士は送れない）
	// オーケストレーター → nobody: ErrNotFound / 自分宛て: ErrValidation / ソロ: ErrConflict
}

func TestUserCopyTo(t *testing.T) {
	// エージェント → (オーケストレーター, true)、オーケストレーター自身 → false、ソロ → false
}

func TestBlockersIncludeIdleCheckouts(t *testing.T) {
	// 使われていないチェックアウトに未コミットがあれば Blocker になる。オーケストレーターは数えない
}

func TestParseModeAcceptsBoth(t *testing.T) {
	// "solo" と "orchestrated" を受け、"team" は ErrValidation
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/domain/task/` / Expected: FAIL

- [ ] **Step 3: Produces を実装し、`Blockers` を使う呼び出し元（`app/task`、`desktop/views.go` の `blockerViews`）をコンパイルが通るだけ直す**

- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/domain/... ./internal/app/... ./internal/desktop/...` / Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: オーケストレーターのいるタスクの組み立てと、エージェントを増やす計画、宛先の決まり"`

---

### Task 4: メッセージの送り手と、会話の左右

**Files:**
- Modify: `internal/domain/timeline/event.go`、`internal/domain/timeline/item.go`
- Test: `internal/domain/timeline/event_test.go`、`item_test.go`

**Interfaces:**
- Produces:
  - `Event` に `From string`（`""` は利用者、`orchestrator` かエージェント名）と `To string`（利用者がエージェントに書いたことをオーケストレーターに知らせるときの宛先）を足す。`message` の `user` のときだけ使う。
  - `func (e Event) Prompt() string`: `From != ""` → `［<From> より］<Text>`、`From == "" && To != ""` → `［あなた → <To>］<Text>`、ほかは `Text`。
  - `Item` に `From`、`To` を足し、`Build` が message の項目に写す。
  - `func (i Item) IsOutgoing() bool`: message の user で、`From` が `""` か `FromOrchestrator`。
  - `const ToolWsMsg = "mcp__plugin_tsumugi_ws__ws_msg"`。`Build` は、この道具の tool_use を作業に入れず、message の assistant の項目（`To` は入力の `to`、`Text` は入力の `text`）にする。対の tool_result は捨てる。入力が読めなければ、今までどおり作業に入れる。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPrompt(t *testing.T) {
	tests := []struct{ ev timeline.Event; want string }{
		{timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, Text: "直して"}, "直して"},
		{timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: "br-cluster", Text: "終わりました"}, "［br-cluster より］終わりました"},
		{timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "br-cluster", Text: "止めて"}, "［あなた → br-cluster］止めて"},
	}
	// 各 ev.Prompt() == want
}

func TestIsOutgoing(t *testing.T) {
	// From "" と "orchestrator" の user は true、From "br-cluster" の user と assistant は false
}

func TestBuildTurnsWsMsgIntoMessage(t *testing.T) {
	// tool_use ws_msg {"to":"orchestrator","text":"終わりました"} と、その tool_result →
	// 項目は 1 つ: message、assistant、To "orchestrator"、Text "終わりました"（作業の項目は無い）
	// 入力が壊れた ws_msg → 作業の項目のまま
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/domain/timeline/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: 時系列のメッセージに送り手を持たせ、CLI に流す文と会話の左右を決める"`

---

### Task 5: 保存（役割、チェックアウト、送り手、更新の取り合い、溜め置き）

**Files:**
- Modify: `internal/infra/filestore/task.go`、`timeline.go`、`store.go`
- Create: `internal/infra/filestore/outbox.go`
- Create: `internal/infra/filestore/testdata/state-solo-mvp.json`（前段の形の state.json。利用者の実データでなく、手で書いた見本）
- Test: `internal/infra/filestore/task_test.go`、`outbox_test.go`、`timeline_test.go`

**Interfaces:**
- Consumes: Task 2〜4 の型
- Produces:
  - `taskRow` に `orchestrator *agentRow`（`omitempty`）と `checkouts []checkoutRow`（`omitempty`）、`agentRow` に `role`（`omitempty`）、イベントの行に `from`、`to`（`omitempty`）。
  - `func (r *TaskRepository) Update(ctx context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error)`（store の mutex の中で読み、fn を当て、保存。fn のエラーなら何も書かない。無い ID は `ErrNotFound`）
  - `type OutboxRepository`（`Store.Outbox()`）: `Push(ctx, id agent.ID, ev timeline.Event) error`、`List(ctx, id agent.ID) ([]timeline.Event, error)`（無ければ空）、`Drop(ctx, id agent.ID, n int) error`（先頭から n 件消す）、`Delete(ctx, id agent.ID) error`。`state.json` の `outbox` に置く。
  - `FindByAgent` はオーケストレーターの ID でもタスクを返す（今は `Agents` の行だけを見ている）。
  - `app/task.Repository` と `session.AgentStore` に `Update` を足す（interface の変更は Task 7 と Task 6 で使う側が行うが、実装と `var _` はここで足す）。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestLoadSoloMVPState(t *testing.T) {
	// testdata/state-solo-mvp.json を t.TempDir() に置いて Open → Tasks().List
	// 1 件、IsSolo、Agents[0].Role が RoleAgent、Orchestrator はゼロ値、Checkouts は空
}

func TestSaveOrchestratedRoundTrip(t *testing.T) {
	// オーケストレーター（セッション ID つき）とチェックアウト 2 つのタスクを保存し、開き直して同じ値で読める
}

func TestFindByAgentFindsOrchestrator(t *testing.T) {
	// オーケストレーターのいるタスクを保存 → オーケストレーターの ID で FindByAgent → そのタスク
}

func TestUpdateIsAtomic(t *testing.T) {
	// 同じタスクに 50 回ずつ、2 つの goroutine から Update でエージェントのセッション ID を書く
	// 終わったあと両方のエージェントに最後のセッション ID が残っている（-race で流す）
}

func TestUpdateErrorWritesNothing(t *testing.T) {
	// fn がエラーを返したら state.json は変わらない
}

func TestOutboxSurvivesReopen(t *testing.T) {
	// Push 2 件 → Open し直す → List で 2 件が順に → Drop(1) → List で 1 件
}

func TestEventFromToRoundTrip(t *testing.T) {
	// From と To つきの message を Append して List で同じ値
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test -race ./internal/infra/filestore/` / Expected: FAIL

- [ ] **Step 3: 実装する**

- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./internal/infra/filestore/` / Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: オーケストレーターとチェックアウトとメッセージの溜め置きを保存し、タスクの更新を取り合わないようにする"`

---

### Task 6: 宛先に届ける、溜めて流す（session.Manager）

**Files:**
- Modify: `internal/app/session/manager.go`、`cli.go`、`repository.go`
- Modify: `internal/app/session/sessiontest/fake.go`
- Test: `internal/app/session/manager_test.go`、`deliver_test.go`

**Interfaces:**
- Consumes: Task 4 の `Event.Prompt`、Task 5 の `Update` と outbox
- Produces:
  - `StartOptions` に `PermissionMode string`（空なら付けない）、`AllowedTools []string`、`DisallowedTools []string` を足す。
  - `type Outbox interface { Push(ctx, id agent.ID, ev timeline.Event) error; List(ctx, id agent.ID) ([]timeline.Event, error); Drop(ctx, id agent.ID, n int) error }`、`Deps` に `Outbox Outbox`。
  - `AgentStore` に `Update(ctx, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error)` を足し、`saveSession` は `Update` の中で `ReplaceAgent` する。
  - `func (m *Manager) Deliver(ctx context.Context, id agent.ID, ev timeline.Event) error`: op を取り、時系列に記録 → outbox に積む → ターミナルで操作中なら返る → 動いていなければ起動（`--resume`）→ 溜まっている分を先頭から `SendUser(ev.Prompt())` で流し、1 件ごとに `Drop(1)` → 状態を進める。
  - `Send`（利用者が画面から送る）も、起動したあと自分の文を送る前に、溜まっている分を流す。
  - `ReturnFromTerminal` は stopped にしたあと、溜まっていれば起動して流す。
  - `func (m *Manager) Retire(ctx context.Context, id agent.ID) error`（止めて、以後の `Send` と `Deliver` を `ErrConflict` で断る）、`func (m *Manager) Reinstate(id agent.ID)`（断るのをやめる）。

- [ ] **Step 1: 失敗するテストを書く**（`sessiontest` のフェイクのアダプターとプロセス）

```go
func TestDeliverStartsStoppedAgent(t *testing.T) {
	// 停止中のエージェントに From "orchestrator" の記録を Deliver → 起動 1 回、SendUser に "［orchestrator より］本文"、
	// 時系列に From つきで 1 件、outbox は空
}

func TestDeliverQueuesWhileInTerminal(t *testing.T) {
	// ターミナルで操作中に Deliver 2 件 → 起動しない、outbox に 2 件、時系列に 2 件
	// ReturnFromTerminal → 起動し、2 件を順に SendUser、outbox は空
}

func TestSendFlushesQueuedFirst(t *testing.T) {
	// outbox に 1 件ある停止中のエージェントに利用者が Send → SendUser の順が [溜まっていた 1 件, 利用者の文]
}

func TestDeliverKeepsQueueWhenSendFails(t *testing.T) {
	// SendUser が失敗 → outbox に残る（少なくとも 1 回）
}

func TestRetiredRefusesDeliver(t *testing.T) {
	// Retire → プロセスは止まり、Deliver と Send は ErrConflict で起動しない。Reinstate のあとは Deliver で起動する
}

func TestConcurrentSessionsKeepBoth(t *testing.T) {
	// 同じタスクの 2 体が同時に session の記録を受け取る → 両方のセッション ID が保存されている（-race）
}
```

- [ ] **Step 2〜4**: Run: `go test -race ./internal/app/session/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: エージェントにメッセージを届け、ターミナルで操作中なら溜めて、戻ったときに流す"`

---

### Task 7: 複数リポのタスクを作る、エージェントを増やす、閉じる（app/task）

**Files:**
- Modify: `internal/app/task/service.go`、`repository.go`
- Create: `internal/app/task/spawn.go`
- Modify: `internal/app/task/tasktest/fake.go`
- Test: `internal/app/task/service_test.go`、`spawn_test.go`

**Interfaces:**
- Consumes: Task 3 の `PlanCheckouts`、`CreateOrchestrated`、`PlanSpawn`、`AddAgent`、`Worktrees`、`Members`。Task 5 の `Repository.Update`。
- Produces:
  - `CreateInput` を `{ Workspace workspace.Name; Name branch.Name; Repos []RepoChoice }` に変える。`type RepoChoice struct { Repo repo.Path; Base branch.Name }`（Base がゼロ値ならデフォルトブランチ）。
  - `NeedBaseError` に `Repo repo.Path` を足す（どのリポのデフォルトブランチが分からないか）。
  - `type FetchFailedError struct { Repos []repo.Path }`（`Unwrap` は `domain.ErrConflict`、`Error` は「次のリポを取得できませんでした: …」）。fetch に失敗したリポを全部集めてから返し、何も作らない。
  - `Create` の流れ: リポが 0 → `ErrValidation`。全リポで fetch → base を決める → 全リポでブランチの有無を確かめる（どれかにあれば `ErrConflict`）→ タスクのディレクトリの有無 → `PlanCheckouts` → 全部の detached worktree を作る（途中で失敗したら、それまでに作った worktree とディレクトリを消してから返す）。リポが 1 つならソロ（前段と同じく `SwitchCreate` とエージェント 1 体）。2 つ以上なら `CreateOrchestrated`（オーケストレーターは `agent.NewOrchestrator(NewAgentID(), taskDir)`、エージェントは 0 体）。
  - `func (s *Service) Spawn(ctx context.Context, id task.ID, ref string) (agent.Agent, error)`: タスクを読み `FindCheckout(ref)` → `PlanSpawn` → `NewWorktree` なら `BranchExists`（あれば `ErrConflict`）、`AddDetachedWorktree(checkout.RepoDir, plan.Worktree, checkout.Base)` → `SwitchCreate(plan.Worktree, plan.Branch)` → `Update` の中で `AddAgent` → `Publish(app.TaskChanged{Task: id})`。保存の前に失敗したら、新しく作った worktree だけ消す（使い回したチェックアウトは消さない）。
  - `Spawn` は Service の mutex 1 つで直列にする。
  - `Deps` に `Publisher app.Publisher` を足す。
  - `Stopper` を `{ Stop(ctx, agent.ID) error; Retire(ctx, agent.ID) error; Reinstate(agent.ID) }` に変える（実装は Task 6 の Manager）。
  - `Close`: `Members()` 全員について、ターミナルで操作中なら `ErrAgentInTerminal`。調べるのは `Worktrees()`。止めるのは `Members()` 全員で、`Stop` でなく `Retire` を使う。止めたあとの確認で閉じるのをやめるときは、全員を `Reinstate` してから返す。worktree の削除は `Worktrees()` 全部。ブランチの削除はエージェントの分だけ。時系列と outbox の削除は `Members()` 全員（`Deps` に `Outbox OutboxDeleter` を足す。`Delete(ctx, agent.ID) error`）。
  - `app/events.go` に `type TaskChanged struct { Task task.ID }` を足す。

- [ ] **Step 1: 失敗するテストを書く**（`tasktest` のフェイクで組む）

```go
func TestCreateOrchestrated(t *testing.T) {
	// リポ 2 つ → Mode orchestrated、Checkouts 2、Agents 0、Orchestrator の作業場所 = タスクのディレクトリ
	// git の呼び出し: Fetch×2、DefaultBranch×2、BranchExists×2、AddDetachedWorktree×2。SwitchCreate は呼ばない
}

func TestCreateFetchFailureListsRepos(t *testing.T) {
	// 3 つのうち 2 つで Fetch が失敗 → FetchFailedError{Repos: その 2 つ}、errors.Is(err, ErrConflict)、AddDetachedWorktree は 0 回
}

func TestCreateNeedBaseNamesRepo(t *testing.T) {
	// 2 つ目のリポのデフォルトブランチが分からない → NeedBaseError.Repo がそのリポ、何も作らない
}

func TestCreateCleansUpOnSecondWorktreeFailure(t *testing.T) {
	// 2 つ目の AddDetachedWorktree が失敗 → 1 つ目の worktree を RemoveWorktree し、タスクのディレクトリを RemoveAll
}

func TestCreateSoloStillWorks(t *testing.T) {
	// リポ 1 つ → 前段と同じソロ（SwitchCreate とエージェント 1 体）
}

func TestSpawnReusesCheckoutThenAddsWorktree(t *testing.T) {
	// 1 回目: AddDetachedWorktree なし、SwitchCreate(チェックアウト, タスク名)
	// 2 回目: AddDetachedWorktree(本体, <タスク>/br-cluster-2, base)、SwitchCreate(…, <タスク名>-2)
	// どちらも TaskChanged を 1 回発行
}

func TestSpawnBranchExists(t *testing.T) {
	// <タスク名>-2 がリモートにある → ErrConflict、worktree を作らない
}

func TestSpawnCleansUpNewWorktreeOnSaveFailure(t *testing.T) {
	// Update が失敗 → 新しく作った worktree だけ RemoveWorktree
}

func TestConcurrentSpawns(t *testing.T) {
	// 同じリポで Spawn を 2 つ同時に → 1 つはチェックアウト、もう 1 つは -2。RemoveWorktree は 0 回（-race）
}

func TestCloseRetiresBeforeStopping(t *testing.T) {
	// Close は Members 全員を Retire する。止めたあとの確認で未コミットが見つかれば、全員を Reinstate して ErrConflict
}

func TestCloseOrchestrated(t *testing.T) {
	// オーケストレーターも Retire、使っていないチェックアウトも RemoveWorktree、
	// ブランチの削除はエージェントの分だけ、時系列と outbox の削除はオーケストレーターを含めた全員
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/app/task/` / FAIL → 実装 → PASS（`desktop.CreateTask` はコンパイルが通るだけ直す。リポ 1 つを `Repos` に入れる。本格的な変更は Task 13）

- [ ] **Step 5: Commit** — `git commit -m "feat: 複数リポのタスクを作り、オーケストレーターの依頼でエージェントを増やせるようにする"`

---

### Task 8: CLI の起動引数に縛りを足す（infra/claude）

**Files:**
- Modify: `internal/infra/claude/protocol.go`
- Test: `internal/infra/claude/protocol_test.go`

**Interfaces:**
- Consumes: Task 6 の `StartOptions` の新しい項目、Task 1 で決めた複数パターンの渡し方
- Produces: `Args` と `TerminalArgs` が、空でなければ `--permission-mode <値>`、`--allowedTools …`、`--disallowedTools …` を付ける（ターミナルで開いたときも同じ縛りにするため。6.6 節）。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestArgsWithRestrictions(t *testing.T) {
	opts := session.StartOptions{ /* 前段の値 */ PermissionMode: "default",
		AllowedTools: []string{"mcp__plugin_tsumugi_ws__*", "Bash(git status*)"}, DisallowedTools: []string{"Edit", "Write"}}
	// Args と TerminalArgs の両方に、Task 1 の README に書いた形で 3 つの引数が入る
	// 空の StartOptions では 3 つとも付かない（前段のテストがそのまま通る）
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/infra/claude/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: claude の起動引数に許可モードと道具の許可・禁止を足す"`

---

### Task 9: オーケストレーションのユースケース（app/orchestration）

**Files:**
- Create: `internal/app/orchestration/service.go`
- Create: `internal/app/orchestration/orchestrationtest/fake.go`
- Test: `internal/app/orchestration/service_test.go`

**Interfaces:**
- Consumes: Task 3 の `RequireOrchestrator`、`Recipient`、`UserCopyTo`、Task 7 の `task.Service.Spawn`、Task 6 の `Manager.Deliver` / `Send` / `Status`
- Produces:
  - `type Tasks interface { FindByAgent(ctx, agent.ID) (task.Task, error) }`
  - `type Spawner interface { Spawn(ctx, task.ID, string) (agent.Agent, error) }`（実装は `*apptask.Service`。string はチェックアウトの名前かリポのフルパス）
  - `type Sessions interface { Deliver(ctx, agent.ID, timeline.Event) error; Send(ctx, agent.ID, string) error; Status(agent.ID) agent.Status }`（実装は `*session.Manager`）
  - `type Member struct { Agent agent.Agent; Status agent.Status }`
  - `func NewService(d Deps) *Service`（`Deps{Tasks, Spawner, Sessions, Now func() time.Time}`）
  - `func (s *Service) Spawn(ctx, caller agent.ID, ref, instruction string) (agent.Agent, error)`: `RequireOrchestrator` → `Spawner.Spawn` → `Deliver(新しいエージェント, message user From "orchestrator" Text instruction)`。
  - `func (s *Service) Message(ctx, caller agent.ID, to, text string) error`: `Recipient` → `Deliver(宛先, From = 送り手の名前)`。
  - `func (s *Service) Members(ctx, caller agent.ID) ([]Member, error)`: 同じタスクの `Agents`（オーケストレーターは含めない）と、それぞれの状態。
  - `func (s *Service) SendFromUser(ctx, id agent.ID, text string) error`: `Sessions.Send` → `UserCopyTo` が true なら `Deliver(オーケストレーター, message user To = エージェント名)`。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestSpawnDeliversFirstInstruction(t *testing.T) {
	// Spawn → Spawner に (タスク, リポ)、Deliver に (新しいエージェント, From "orchestrator", Text 指示)
}

func TestSpawnByAgentIsRejected(t *testing.T) {
	// 呼び出し元がエージェント → ErrConflict、Spawner も Deliver も呼ばない
}

func TestMessageRoutes(t *testing.T) {
	// エージェント → orchestrator: Deliver(オーケストレーター, From "br-cluster")
	// エージェント → 別のエージェント: ErrValidation、Deliver なし
}

func TestSendFromUserCopiesToOrchestrator(t *testing.T) {
	// オーケストレーターのいるタスクのエージェントに利用者が送る → Send(エージェント)、Deliver(オーケストレーター, To "br-cluster")
	// ソロ → Send だけ
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/app/orchestration/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: オーケストレーターとエージェントのやり取りのユースケースを足す"`

---

### Task 10: ソケットの入口（internal/wsproto と internal/wsapi）

**Files:**
- Create: `internal/wsproto/wsproto.go`（要求と応答の JSON の形。`wsapi` と `mcp` が共有する）
- Create: `internal/wsapi/server.go`
- Modify: `.golangci.yml`（depguard: `wsapi` は `app` と `domain` と `wsproto` だけ、`wsproto` は標準ライブラリだけ）、`.claude/rules/go-architecture.md`（層の図と表）
- Test: `internal/wsapi/server_test.go`

**Interfaces:**
- Consumes: Task 9 の `orchestration.Service` のメソッド
- Produces:
  - `wsproto.Request{Op string; Agent string; Repo string; To string; Text string}`（`Op` は `spawn` / `msg` / `ls`）、`wsproto.Response{OK bool; Error string; Name string; Members []wsproto.Member}`、`wsproto.Member{Name, Repo, Branch, Status string}`、`func wsproto.Call(socket string, req Request) (Response, error)`（1 回の接続で 1 行送り 1 行読む。上限 60 秒）
  - `type Handler interface` に Task 9 の `Spawn` / `Message` / `Members` の 3 つ。
  - `func Listen(socket fspath.Abs, h Handler) (*Server, error)`（残骸を消し、0600 で待ち受ける）、`func (s *Server) Serve()`、`func (s *Server) Close() error`
  - 要求の検証（`agent.ParseID`）に失敗したら、`OK false` と日本語の理由。Handler のエラーも `err.Error()` を `Error` に入れて返す（理由をオーケストレーターに見せるため）。

- [ ] **Step 1: 失敗するテストを書く**（`t.TempDir()` のソケットと偽の Handler）

```go
func TestServerRoundTrip(t *testing.T) {
	// spawn → Name、msg → OK、ls → Members。偽の Handler に渡った caller とリポと本文を確かめる
}

func TestServerReturnsErrorLine(t *testing.T) {
	// Handler が ErrConflict「エージェントは 5 体までです」→ OK false、Error にその文
	// 壊れた JSON、知らない Op、形の悪い agent → OK false と理由（サーバーは落ちない）
}

func TestListenRemovesStaleSocketAndRestrictsMode(t *testing.T) {
	// 残骸のファイルがあっても待ち受けられ、パーミッションは 0600
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/wsapi/ ./internal/wsproto/` と `mise run lint` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: ws の MCP サーバーから呼ばれる Unix ソケットの入口を足す"`

---

### Task 11: MCP サーバー `tsumugi mcp`

**Files:**
- Create: `internal/mcp/server.go`
- Modify: `main.go`（引数が `mcp` なら Wails の初期化より前に `mcp.Run` へ振り分ける）
- Create: `internal/infra/plugin/files/.mcp.json`
- Modify: `go.mod`、`go.sum`（`github.com/modelcontextprotocol/go-sdk v1.9.1`）、`.golangci.yml`（depguard: `mcp` は `wsproto` と go-sdk と標準ライブラリだけ）、`.claude/rules/go-architecture.md`
- Test: `internal/mcp/server_test.go`、`internal/infra/plugin/plugin_test.go`（`.mcp.json` が設置されること）

**Interfaces:**
- Consumes: Task 10 の `wsproto.Call`、Task 1 で確かめた `.mcp.json` の形
- Produces:
  - `func Run(ctx context.Context, in io.Reader, out io.Writer, getenv func(string) string) int`
  - 道具: `ws_msg`（`to`、`text`）、`ws_ls`（引数なし）、`ws_spawn`（`repo`: リポの名前かフルパス、`instruction`）。`ws_spawn` は `WS_ROLE=orchestrator` のときだけ出す。各道具は `WS_SOCKET` に `wsproto.Call` し、`OK false` なら `isError: true` で `Error` の文を返す。説明文は日本語（`ws_msg` は「宛先は orchestrator かエージェント名。相手が読むのは待たない」など）。
  - `WS_SOCKET` か `WS_AGENT_ID` が無ければ、道具を呼んだときに「tsumugi の外では使えません」のエラー。

- [ ] **Step 1: 失敗するテストを書く**（go-sdk のメモリ上の通信と、`t.TempDir()` のソケットに立てた偽のサーバー）

```go
func TestToolsByRole(t *testing.T) {
	// WS_ROLE=agent → ws_msg と ws_ls だけ、orchestrator → 3 つ
}

func TestMsgForwardsToSocket(t *testing.T) {
	// ws_msg {to: "orchestrator", text: "終わりました"} → ソケットに {op: msg, agent: WS_AGENT_ID, to, text}
}

func TestToolErrorFromApp(t *testing.T) {
	// ソケットが OK false → CallToolResult.IsError true、本文にその理由
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/mcp/ ./internal/infra/plugin/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: 同梱プラグインの MCP サーバー ws を tsumugi mcp として足す"`

---

### Task 12: 役割ごとの起動の指定、スキル、フック ②

**Files:**
- Modify: `internal/desktop/spec.go`
- Create: `internal/infra/plugin/files/skills/orchestrator/SKILL.md`
- Modify: `internal/infra/plugin/files/skills/agent-rules/SKILL.md`
- Modify: `internal/domain/guard/guard.go`、`internal/hook/hook.go`
- Test: `internal/desktop/spec_test.go`、`internal/domain/guard/guard_test.go`、`internal/hook/hook_test.go`

**Interfaces:**
- Consumes: Task 2 の `Role`、Task 6 の `StartOptions` の新しい項目、Task 1 で決めたパターンの書き方
- Produces:
  - `func Spec(t task.Task, a agent.Agent, pluginDir, socket fspath.Abs, selfBin string) session.StartOptions`: オーケストレーターなら作業場所 `t.Dir`、Global Constraints の縛り、環境変数（`WS_WORKTREE` と `WS_TASK_DIR` なし）、オーケストレーターの役割の指示。エージェントなら前段の指定に `WS_SOCKET`、`WS_TASK_DIR`、`AllowedTools: ["mcp__plugin_tsumugi_ws__*"]`、オーケストレーターのいるタスクなら役割の指示に報告の一文。
  - `guard.Decide(r Request, worktree, taskDir fspath.Abs, resolve func(string) string) Decision`: Bash のコマンドが `taskDir/` の下を指していて、自分の worktree の下でなければ拒否（「tsumugi: 同じタスクのほかの worktree には触れません。」）。taskDir がゼロ値なら、この判定はしない。
  - `hook.Run` は `WS_TASK_DIR` を読む（無ければゼロ値）。
  - `tsumugi:orchestrator` スキル: タスクの分け方、いつ `ws_spawn` するか（1 リポ 1 体が基本、同じリポの 2 体目は並行できる別の作業のときだけ）、リポ間の整合性の確かめ方（`git diff` と `git log` を読む。編集はしない）、エージェントへの指示の書き方、利用者への報告の書式。`agent-rules` スキル: 「オーケストレーターのいるタスクでは」の節を足す（報告は `ws_msg`、ほかのエージェントには送れない、宛先は `orchestrator`）。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestSpecOrchestrator(t *testing.T) {
	// Cwd = タスクのディレクトリ、PermissionMode "default"、DisallowedTools [Edit Write NotebookEdit]、
	// AllowedTools に mcp__plugin_tsumugi_ws__* と git status など 7 つ、Env に WS_ROLE=orchestrator と WS_SOCKET、WS_WORKTREE なし、
	// SystemPrompt に「オーケストレーター」「tsumugi:orchestrator」と全リポの名前
}

func TestSpecAgentInOrchestratedTask(t *testing.T) {
	// PermissionMode は空、AllowedTools は ws だけ、Env に WS_TASK_DIR と WS_SOCKET、SystemPrompt に「ws_msg」
}

func TestSpecSoloUnchanged(t *testing.T) {
	// ソロの SystemPrompt に ws_msg を含まない
}

func TestDecideSiblingWorktree(t *testing.T) {
	// taskDir /ws/a/tasks/x、worktree /ws/a/tasks/x/br-cluster:
	// "cat /ws/a/tasks/x/zitadel-tf/main.tf" → 拒否、"cat /ws/a/tasks/x/br-cluster/a.go" → 許可、
	// "ls /ws/a/tasks/x/br-cluster-2" → 拒否（前方一致で取り違えない）、taskDir がゼロ値 → 許可
}
```

- [ ] **Step 2〜4**: Run: `go test ./internal/desktop/ ./internal/domain/guard/ ./internal/hook/` / FAIL → 実装 → PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: オーケストレーターの起動の指定とスキルを足し、フックでほかの worktree へのコマンドを拒否する"`

---

### Task 13: 画面との境界と配線（desktop、main.go）

**Files:**
- Modify: `internal/desktop/service.go`、`views.go`、`errors.go`、`publisher.go`
- Modify: `main.go`
- Modify: `frontend/bindings/`（`mise run gen` の生成物）
- Test: `internal/desktop/service_test.go`、`views_test.go`、`errors_test.go`、`publisher_test.go`

**Interfaces:**
- Consumes: Task 6、7、9、10、11、12
- Produces:
  - `CreateTaskInput` を `{Workspace, Name string; Repos []RepoInput; FirstMessage string}`、`RepoInput{Repo, Base string}` に変える。`CreateTask` は、ソロならエージェントに、オーケストレーターのいるタスクならオーケストレーターに、FirstMessage を送る。
  - `Send` は `orchestration.Service.SendFromUser` を呼ぶ（`Deps` に `Orchestration *orchestration.Service`）。
  - `AgentView` に `Role string`。`TaskView.Agents` はオーケストレーターを先頭に入れる（`Members()` の順）。
  - `ItemView` に `From string`、`To string`、`Outgoing bool`（`Item.IsOutgoing()`）。
  - `MarshalError`: `FetchFailedError` → `code: "fetch_failed"` と `repos: []string`。`need_base` に `repo: string`。
  - `Publisher`: `app.TaskChanged` → Wails のイベント `task:changed` に `{taskId}`。
  - `desktop.Deps` に `Socket io.Closer` を足し、`ServiceShutdown` はソケットを閉じてから `StopAll` する（終了の途中に届いた `ws_msg` でプロセスを起こさないため）。
  - `main.go`: `tsumugi mcp` の振り分け、`support.Join("ws.sock")`、`wsapi.Listen` → `go Serve()`、`desktop.Deps.Socket` に渡す、`Spec` に socket を渡す、`var _` の確認（`orchestration.Spawner = (*apptask.Service)(nil)`、`orchestration.Sessions = (*session.Manager)(nil)`、`wsapi.Handler = (*orchestration.Service)(nil)`、`session.Outbox = (*filestore.OutboxRepository)(nil)` など）。
  - `.claude/rules/desktop-api.md` のイベントの節に `task:changed` を足す。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestTreeViewPutsOrchestratorFirst(t *testing.T) {
	// オーケストレーターのいるタスク → Agents[0].Role "orchestrator"、続けてエージェント。ソロ → Role "agent" の 1 体だけ
}

func TestItemViewCarriesSender(t *testing.T) {
	// From "br-cluster" の user → From、Outgoing false。From "" → Outgoing true
}

func TestMarshalErrorFetchFailed(t *testing.T) {
	// code "fetch_failed"、repos に 2 つ。need_base に repo
}

func TestServiceShutdownClosesSocketFirst(t *testing.T) {
	// 偽の Socket と、止める順を記録する偽の Sessions で、Close → StopAll の順
}

func TestPublisherTaskChanged(t *testing.T) {
	// TaskChanged → "task:changed" と {taskId}
}

func TestServiceRejectsInvalidInput(t *testing.T) {
	// 既存の表に CreateTask の Repos の各項目（空のリポ、形の悪い Base）を足す
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/desktop/` / Expected: FAIL

- [ ] **Step 3: 実装し、バインディングを作り直す** — Run: `mise run gen`

- [ ] **Step 4: 通ることを確かめる** — Run: `mise run test && mise run lint && go build ./...` / Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: 複数リポのタスクとオーケストレーターを画面との境界に出し、ソケットと MCP サーバーを配線する"`

---

### Task 14: タスク作成の画面を複数リポにする

**Files:**
- Modify: `frontend/src/api/client.ts`、`frontend/src/testing/fakeApi.ts`、`samples.ts`
- Modify: `frontend/src/features/task/NewTaskDialog.tsx`、`NewTaskDialog.stories.tsx`
- Test: `frontend/src/features/task/NewTaskDialog.test.tsx`

**Interfaces:**
- Consumes: Task 13 の `CreateTaskInput`、`fetch_failed`、`need_base` の `repo`
- Produces:
  - リポは複数選べる。ワークスペースの候補はチェックボックス、`ghq list` の検索で見つけたものは選んだ一覧に足す。選んだリポは一覧で外せる。
  - 1 つならソロ、2 つ以上なら「オーケストレーターが起動します」と添え、最初の指示の欄の名前を「オーケストレーターへの最初の指示」にする。
  - `need_base`: そのリポの横にブランチの選択を出す。`fetch_failed`: 取得できなかったリポを並べ、「外して作る」で、そのリポを外して作り直す。
  - `ApiError` に `repo` と `repos` を持たせる。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("リポを 2 つ選ぶと、オーケストレーター向けの指示として作る", async () => {
  // 候補を 2 つチェック → 「オーケストレーターへの最初の指示」に入力 → 作成
  // createTask に repos 2 件と firstMessage
});

test("取得できなかったリポを外して作り直す", async () => {
  // 1 回目の createTask が fetch_failed（repos: [b]）→ 「外して作る」→ 2 回目は repos に a だけ
});

test("デフォルトブランチが分からないリポだけにブランチの選択を出す", async () => {
  // need_base（repo: b、candidates）→ b の横で develop を選ぶ → 2 回目の b の base が develop
});
```

- [ ] **Step 2〜4**: Run: `cd frontend && npm test -- NewTaskDialog` / FAIL → 実装 → PASS。`npm run lint`、`npm run build` も通す。

- [ ] **Step 5: Commit** — `git commit -m "feat: タスクを作る画面で複数のリポを選べるようにする"`

---

### Task 15: ツリーと会話でオーケストレーターを見せる

**Files:**
- Modify: `frontend/src/features/workspace/WorkspaceTree.tsx`、`agentStatus.ts`
- Modify: `frontend/src/features/conversation/ConversationPane.tsx`
- Modify: `frontend/src/app/agentEvents.ts`、`useAgentEvents.ts`
- Modify: stories（`WorkspaceTree`、`ConversationPane`、`app/TitleBar`、`app/Shell`）
- Test: `WorkspaceTree.test.tsx`（新規）、`ConversationPane.test.tsx`、`useAgentEvents.test.tsx`

**Interfaces:**
- Consumes: Task 13 の `AgentView.role`、`ItemView.from` / `to` / `outgoing`、`task:changed`
- Produces:
  - ツリー: オーケストレーターのいるタスクでは、タスクの下の先頭に「オーケストレーター」の行（状態の印つき）。タスクを押すとオーケストレーターを選ぶ（`agents[0]`。ソロでは今までどおり唯一のエージェント）。
  - 見出し: オーケストレーターなら「あなた ⇄ オーケストレーター」、オーケストレーターのいるタスクのエージェントなら「オーケストレーター ⇄ <名前>」、ソロなら今までどおり。
  - メッセージ: 左右は `outgoing`。名前は、user なら `from` が空で `to` が空 →「あなた」、`to` があれば「あなた → <to>」、`from` が `orchestrator` →「オーケストレーター」、ほか → `from`。assistant なら会話の相手（オーケストレーターなら「オーケストレーター」）。assistant で `to` があれば（`ws_msg` で送った文）「<相手> → <to の名前>」。頭文字も同じ規則。
  - `task:changed` を受けたらツリーのクエリを無効にする。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("オーケストレーターのいるタスクは、先頭にオーケストレーターの行を出す", async () => { /* … */ });
test("エージェントの会話では、オーケストレーターからの指示が右で名前つき", async () => {
  // from: "orchestrator" の user が右（あなたの発言と同じ側）、名前「オーケストレーター」
});
test("エージェントの会話では、ws_msg で送った報告が左に「br-cluster → オーケストレーター」で出る", async () => {
  // assistant で to: "orchestrator" の項目
});
test("オーケストレーターの会話では、エージェントからの報告が左で名前つき", async () => {
  // from: "br-cluster" の user が左、名前「br-cluster」。to つきの user は「あなた → br-cluster」で右
});
test("task:changed でツリーを取り直す", async () => { /* … */ });
```

- [ ] **Step 2〜4**: Run: `cd frontend && npm test` / FAIL → 実装 → PASS。`npm run lint`、`npm run build`、`npm run build-storybook` も通す。Storybook で、オーケストレーターの会話とエージェントの会話の左右を目で確かめる。

- [ ] **Step 5: Commit** — `git commit -m "feat: ツリーと会話でオーケストレーターとエージェントのやり取りを見せる"`

---

### Task 16: 通しの確認

**Files:**
- Modify: `docs/design.md`（8 節の 2 に「2a は済み、2b と 2c は別の計画」と、この計画へのリンク）
- Modify: `README.md`（使い方に複数リポのタスクを足す。必要なら）

- [ ] **Step 1: 全部の検査を流す**

Run: `mise run test && go test -race ./... && mise run lint && mise run web-lint && mise run web-test && mise run gen && git diff --exit-code frontend/bindings && (cd frontend && npm run build) && mise run package`
Expected: すべて成功、バインディングの差分なし。カバレッジは CI と同じ除外で 80% 以上（`go test -coverprofile` と `.octocov.yml` の exclude）。

- [ ] **Step 2: 利用者に実機で確かめてもらう**（コントローラーが手順を渡す。実際の `~/Library/Application Support/tsumugi/` と `~/dev/workspaces/` を使うため、利用者が行う）

1. 2 つのリポを選んでタスクを作り、最初の指示を書く → オーケストレーターが起動し、ツリーの先頭に出る。
2. オーケストレーターが `ws_spawn` でエージェントを作る → ツリーに増え、エージェントの会話に「オーケストレーター」からの指示が右に出る。オーケストレーターの会話では「エージェントを作る」の作業の行になる。
3. エージェントが `ws_msg` で報告する → オーケストレーターの会話に「メッセージが届く」の作業の行で出て、行を開くと全文が読める（実機の確認のあとで変えた。吹き出しにはしない）。
4. 利用者がエージェントに直接書く → エージェントに届き、オーケストレーターの CLI には `［利用者 → <名前>］本文` で知らせる。オーケストレーターの会話には出さない（実機の確認のあとで変えた）。
5. エージェントを「ターミナルで開く」→ その間にオーケストレーターが送る → 「アプリに戻す」で届く。
6. オーケストレーターが `Edit` を試みると拒否され、`git status` は確認なしで動く。
7. タスクを閉じる → 使っていないチェックアウトも含めて消える。

- [ ] **Step 3: Commit** — `git commit -m "docs: 作る順番 2a が済んだことを設計書に書く"`
