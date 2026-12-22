# ソロからの昇格（作る順番 2b）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ソロのタスクに、あとからオーケストレーターを付けられる。ツリーのタスクの行の「＋」からダイアログを開き、足すリポ（0 個でもよい）と最初の指示を書くと、オーケストレーターが起動し、それまでの会話の要約とエージェントの一覧を受け取る。今のエージェントは止めずに、そのままオーケストレーターの配下に入る。

**Architecture:** 昇格は「ソロの `task.Task` を、オーケストレーターとチェックアウトを持つ形に書き換える」ドメインの操作（`Task.Promote`）にする。ソロのエージェントの worktree からチェックアウトを 1 つ作るので、2a の `ws_spawn`、許可リスト、役割の指示、閉じるときの判定がそのまま使える。git の操作（足すリポの fetch と worktree）は `app/task.Service.Promote` が `Spawn` と同じ mutex の中で行い、書き換えは `Tasks.Update` の中で行う。引き継ぎ（要約、`ws_ls`、今のエージェントへの知らせ、最初の指示）は `app/orchestration.Service.Handoff` が、2a の `Deliver` と `Send` で届ける。

**Tech Stack:** 前段と同じ（Go 1.27.5、Wails v3.1.0、React + TypeScript、TanStack Query、Radix + Tailwind v4、Vitest、Storybook、golangci-lint）。新しい依存は足さない。

**Spec:** `docs/design.md`（特に 6.2 節、6.3 節の 1-2、6.4 節、6.5 節、6.7 節、8 節の 2）

**前段の計画:** `docs/superpowers/plans/2026-12-21-orchestrator-core.md`（層、ルール、テストの書き方はこれに揃える）

## この計画の範囲

- **入れる**: ソロのタスクの昇格（足すリポの選択を含む）、オーケストレーターへの引き継ぎ、今のエージェントへの知らせ、ツリーの「＋」とダイアログ、オーケストレーターの skill の追記、設計書の更新。
- **入れない**: オーケストレーターのいるタスクへのリポの追加（設計書にない。必要になったら別に決める）、ソロに戻すこと（設計書 6.3 節で戻さないと決めてある）。
- **入れない（2c の計画）**: 返事待ちの macOS の通知と Dock のバッジ。

## 利用者が決めたこと（2026-12-21）

- **入口**: ツリーのソロのタスクの行に、マウスを乗せると右端に「＋」が出る（キーボードで行に来たときも出る）。押すと「エージェントを追加」のダイアログが開く。上の帯にはボタンを足さない。
- **1 つのダイアログ**: 設計書の「リポを追加」と「エージェントを追加」は、1 つのダイアログにまとめる。足すリポは 0 個でもよい（0 個なら今のリポだけでオーケストレーターを付け、2 体目はオーケストレーターに頼む）。
- **最初の指示**: ダイアログに「オーケストレーターへの最初の指示」の欄を置く。空でもよい。書けば、引き継ぎのあとに利用者の発言として届く。

## ビルダーに任された点の決定

- **ソロのエージェントのチェックアウト**: `Promote` は、ソロのエージェントから `Checkout{Name: a.Name, Repo: a.Repo, RepoDir: a.RepoDir, Worktree: a.Worktree, Base: a.Base}` を作り、`Checkouts` の先頭に置く。こうすると `FindCheckout`、`PlanSpawn`（同じリポの 2 体目は `-2`）、`orchestratorPrompt`、`worktreeNames`、`Worktrees` が 2a のまま動く。
- **足すリポの名前**（設計書 6.2 節の追記）: 今あるチェックアウトの名前とディレクトリは変えない（エージェントが動いている）。足すリポは `<name>` にし、今あるチェックアウト、ほかの足すリポ、`orchestrator` と大文字と小文字を区別せずにぶつかるものだけを `<owner>-<name>` にする。足すリポ同士でぶつかったときは、2a と同じく両方とも `<owner>-<name>`。それでもぶつかるか、今あるリポと同じリポを選んだら `ErrValidation`。
- **足すリポの検査**: タスクを作るときと同じく、全部を fetch し、デフォルトブランチを決め、タスク名のブランチが無いことを確かめる（`need_base` と `fetch_failed` を同じ形で返す）。加えて、置き場所のディレクトリがもうあれば `ErrConflict`。
- **失敗したときの片付け**: 昇格で作った worktree だけを消す。タスクのディレクトリは消さない（ソロのエージェントの worktree と、その未コミットの変更が中にある）。2a の `cleanup` と `addWorktrees` は最後にタスクのディレクトリを消すので、昇格からは呼ばない。
- **直列にする**: `Promote` は、足すリポの fetch と検査（`pick`）を `task.Service.mu` の外で行う（`Create` と同じ。fetch が固まっても、ほかのタスクの `ws_spawn` と「閉じる」を止めないため）。そのあと `mu` を取り、ソロか、置き場所、worktree の作成、`Tasks.Update` を行う。ソロでないタスクには `ErrConflict`（「このタスクにはもうオーケストレーターがいます」）を、fetch の前に返し、`mu` を取ったあとにも確かめる（`Update` の中の `cur.Promote` も断る）。
- **今のエージェントが動いているあいだ**: 止めない。ターミナルで操作中でも昇格できる。
- **今のエージェントへの知らせ**: Task 1 の試作で、`--resume` に渡した新しい `--append-system-prompt` は効かず、セッションを始めたときの値が残ると分かった（`docs/fixtures/promotion-spike/README.md`）。そのため、ソロで始めたエージェントは、起動し直しても役割の指示からは「報告は `ws_msg`」を知らない。昇格したときに、アプリからの知らせを必ず届ける。停止中でなければ `Deliver` で流す（作業中ならそのターンの中で受け取られ、ターミナルで操作中なら溜めて「アプリに戻す」で流れる）。停止中なら、起こさずに `session.Manager.Enqueue` で記録して溜める（次に起動したとき、ほかのメッセージより先に流れる）。
- **アプリからの知らせの送り手**: `timeline.FromApp = "@tsumugi"`。`@` はエージェント名に使えない文字なので、`kukv/tsumugi` のエージェント `tsumugi` とぶつからない。CLI に流す文は「［tsumugi アプリより］本文」。
- **引き継ぎの見え方**: オーケストレーターの会話では、送り手 `FromApp` の文はたたんだ作業の「引き継ぎ」の行にし、開くと全文を読める（利用者が嫌った大きな「あなた」の吹き出しにしない）。エージェントの会話では、送り手 `FromApp` の文を吹き出しでなく、会話の幅の案内（`Banner` の info）として出す。
- **要約（`timeline.Digest`）**: ソロのエージェントの記録から、利用者の発言（`From` も `To` も空の user の message）とエージェントの発言（assistant の message）の本文だけを古い順に並べる。作業、許可確認、エラーは入れない。1 件は 2,000 文字（rune）までにし、超えた分は「…（以下略）」に置き換える。全体は 16,000 文字までにし、新しいものから残して、省いた件数を先頭に書く。
- **`ws_ls` の文**: 2a では `internal/mcp/server.go` が組んでいた 1 行の形（`<名前>: リポ <repo>、ブランチ <branch>、状態 <status>`）を、`orchestration.MembersText` に移す。ソケットの応答は組んだ文（`wsproto.Response.Text`）を返し、MCP サーバーはそれを出すだけにする。引き継ぎも同じ関数を使う（形が 1 か所に決まる）。
- **届ける順**: ① 今のエージェントへの知らせ → ② オーケストレーターへの引き継ぎ（`Deliver`。ここでオーケストレーターが起動する）→ ③ 最初の指示があれば `Send`（利用者の発言として、引き継ぎのターンの中で受け取られる）。
- **昇格のあとで届けられなかったとき**: 昇格は取り消さない（もう一度昇格はできない）。① の失敗はログだけにする（エージェントは `ws_msg` を知らないままになるが、オーケストレーターからの `ws_msg` には「［orchestrator より］」が付くので、相手は分かる）。② と ③ が溜まっただけ（`session.ErrQueued`）なら成功にする（次に起動したときに先に流れる）。それ以外で失敗したら、`Handoff` は「オーケストレーターは付きましたが、<何>を渡せませんでした。オーケストレーターの会話で、続きを指示してください」という `ErrConflict` を返す。画面との境界はこれをエラーにせず、昇格したタスクと一緒に `Warning` として返す（エラーにすると、ダイアログが開いたまま残り、もう一度押すと「もうオーケストレーターがいます」になるため）。画面は成否によらずツリーを取り直し、昇格できたらダイアログを閉じてオーケストレーターの会話を開き、`Warning` があればアプリの通知で出す。
- **文面（初版）**:
  - 引き継ぎ（`orchestration.handoffText`。`%[1]s` はエージェント名、`%[2]s` は `MembersText`、`%[3]s` は `Digest`）:
    ```
    このタスクは、ソロ（利用者とエージェント %[1]s の直接の会話）から、オーケストレーターのいるタスクになりました。%[1]s はそのまま動いていて、あなたの配下に入ります。%[1]s への指示は `ws_msg` で送ってください（`ws_spawn` で作り直さない）。

    ## 今のエージェント（ws_ls の結果）
    %[2]s

    ## これまでの利用者と %[1]s の会話（メッセージの本文だけ）
    %[3]s

    利用者の指示を待ってください。
    ```
  - 今のエージェントへの知らせ: 「このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。」
  - 要約の見出し: 利用者の発言は `【利用者】`、エージェントの発言は `【<エージェント名>】`。各発言は「見出しの行 + 本文」で、発言のあいだは空行 1 つ。省いたときの先頭の行は「（これより前の <N> 件は省きました）」。発言が無ければ「（まだ会話はありません）」。

## Global Constraints

- 前段と 2a の Global Constraints（`docs/superpowers/plans/2026-12-20-solo-mvp.md`、`docs/superpowers/plans/2026-12-21-orchestrator-core.md`）は全部そのまま守る。とくに: `~/.claude/` 以下に書かない、リポの中に書かない、ghq の本体を編集しない、エージェントには `--permission-mode` を渡さない、画面の文言とコメントとコミットメッセージは日本語。
- 昇格したタスクは、ソロに戻さない（6.3 節）。
- 1 タスクのエージェントは 5 体まで（オーケストレーターは数えない）。昇格はエージェントを増やさない。
- オーケストレーターの起動の縛り（6.4 節）は 2a の `desktop.Spec` のまま。昇格したタスクでも、チェックアウトの名前ごとの `git -C <名前>` が許可リストに入る。
- Go のカバレッジは 80% 以上（`.octocov.yml`）。`internal/desktop` の公開メソッドや型を変えたら `mise run gen` の生成物もコミットする。
- テストと開発中の確認で、利用者が使っている `~/Library/Application Support/tsumugi/` と `~/dev/workspaces/` に書かない（テストは `t.TempDir()`）。

## Review Focus

1. **ソロの worktree に未コミットの変更があるまま昇格し、足すリポの worktree の作成か保存に失敗する**: ソロの worktree とタスクのディレクトリは残り、作りかけの worktree だけが消え、タスクはソロのまま。→ Task 4 の `TestPromoteRollbackKeepsSoloWorktree`。
2. **今のリポと同じ名前のリポを足す**（ソロが `kukv/structure`、足すのが `bright-room/structure`）: 今のエージェントは `structure` のまま、足す側だけが `bright-room-structure` になる。→ Task 2 の `TestPlanAddedKeepsExistingName`。
3. **昇格したタスクで、元のリポに `ws_spawn` する**: チェックアウトが無いエラーではなく、`structure-2` の計画になる。→ Task 2 の `TestPromotedTaskPlansSecondAgent`。
4. **昇格を 2 回押す**（2 つ目の呼び出しが 1 つ目の fetch の最中に来る場合を含む）: 2 回目は worktree を作らずに `ErrConflict`。→ Task 4 の `TestPromoteTwiceConflicts`。
5. **昇格のあとで引き継ぎを届けられない**: ダイアログは閉じてオーケストレーターの会話が開き、昇格したことと、オーケストレーターの会話で続けることが分かる通知が出る。→ Task 5 の `TestHandoffFailureAfterPromotion`、Task 6 の `TestPromoteTaskWarning`、Task 10 の「引き継ぎを渡せなかったら通知を出す」テスト。

---

### Task 1: `--resume` で新しい役割の指示が効くかを試作で確かめる

今のエージェントが次に起動したときに「報告は `ws_msg`」を知るかどうかは、`--resume` に渡した `--append-system-prompt` が前回の値でなく新しい値で効くかで決まる。本物の claude 2.1.353 で確かめる。

**Files:**
- Create: `docs/fixtures/promotion-spike/README.md`（結果の記録）
- Create: `docs/fixtures/promotion-spike/run.py`（2a の `docs/fixtures/orchestrator-spike/run.py` と同じ作り）

**Interfaces:**
- Produces: README に次の答え。Task 5 の「停止中なら起こさない」の前提になる。
  1. `--append-system-prompt "合言葉は りんご"` で始めたセッションを止め、`--resume <id> --append-system-prompt "合言葉は みかん"` で起動し直して「合言葉は？」と聞くと、みかんと答えるか。

- [ ] **Step 1: 一時ディレクトリの git リポで、上の 2 回の起動を stream-json で行うスクリプトを書く**（`~/dev/workspaces/` と ghq の本体には触れない）
- [ ] **Step 2: 動かす** — Run: `python3 -I docs/fixtures/promotion-spike/run.py` / Expected: 2 回目の assistant の message の行を README に貼れる
- [ ] **Step 3: README に結果を書く**（ホームディレクトリのパス、利用者の MCP サーバー名、メールアドレスは消す）。（結果: 効かなかった。下の代わりの形を採った）新しい値が効かなければ、コントローラーに知らせて止まる（そのときは、`session.Manager` に起動せずに記録して溜めるだけの `Enqueue(ctx, id, ev) error` を足し、停止中のエージェントにはそれで知らせを溜める形に Task 5 を変える。今の `Deliver` は停止中の宛先を起動してしまうため）。
- [ ] **Step 4: Commit** — `git commit -m "docs: --resume で新しい役割の指示が効くことを試作で確かめる"`

---

### Task 2: 昇格したタスクの組み立て（domain/task）

**Files:**
- Modify: `internal/domain/task/checkout.go`（`PlanCheckouts` を共通の `planCheckouts` に寄せ、`PlanAdded` を足す）
- Create: `internal/domain/task/promote.go`（`Promote`）
- Test: `internal/domain/task/checkout_test.go`、`internal/domain/task/promote_test.go`、`internal/infra/filestore/task_test.go`

**Interfaces:**
- Consumes: 2a の `Checkout`、`Pick`、`PlanSpawn`、`agent.NewOrchestrator`
- Produces:
  - `func (t Task) PlanAdded(picks []Pick) ([]Checkout, error)`: t の今あるチェックアウト（ソロならソロのエージェントから作ったもの）を名前を変えずに残し、picks の置き場所 `<t.Dir>/<名前>` を選んだ順に決める。名前の規則は「ビルダーに任された点の決定」。今あるリポと同じリポ → `ErrValidation`（「このタスクにもうあるリポです: <repo>」）。
  - `PlanCheckouts(taskDir, picks)` は「今あるチェックアウトが無い」ときの `planCheckouts` にする（2a のテストはそのまま通る）。
  - `func (t Task) Promote(o agent.Agent, added []Checkout) (Task, error)`: ソロでなければ `ErrConflict`（「このタスクにはもうオーケストレーターがいます」）。返すコピーは `Mode` が orchestrated、`Orchestrator` が o、`Checkouts` がソロのエージェントのチェックアウト + added、`Agents` は元のまま。元の Task は変えない。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPromote(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure") // 名前 structure、worktree <タスク>/structure
	added := mustPlanAdded(t, solo, "github.com/kukv/br-cluster")
	o := agent.NewOrchestrator(agent.NewID(), solo.Dir)
	got, err := solo.Promote(o, added)
	// err == nil、got.IsOrchestrated()、got.Orchestrator.ID == o.ID、len(got.Agents) == 1
	// got.Checkouts の名前 = [structure, br-cluster]、Checkouts[0].Worktree == solo.Agents[0].Worktree、Base も同じ
	// solo.IsSolo() のまま（元を変えない）
	_, err = got.Promote(o, nil) // → errors.Is(err, domain.ErrConflict)
}

func TestPromotedTaskPlansSecondAgent(t *testing.T) {
	got := promoted(t, soloTask(t, "github.com/kukv/structure"))
	p, err := got.PlanSpawn(mustCheckout(t, got, "structure"))
	// err == nil、p.NewWorktree == true、p.Name == "structure-2"、p.Branch == <タスク名>-2
}

func TestPlanAddedKeepsExistingName(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	cs, err := solo.PlanAdded([]task.Pick{pick(t, "github.com/bright-room/structure"), pick(t, "github.com/kukv/tsumugi")})
	// err == nil、名前 = [bright-room-structure, tsumugi]、worktree = <タスク>/bright-room-structure と <タスク>/tsumugi
}

func TestPlanAddedRejects(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	// 今あるリポ github.com/kukv/structure → ErrValidation
	// 同じリポを 2 回 → ErrValidation
	// 名前が Structure（大文字）のリポ github.com/x/Structure → x-Structure（大文字と小文字を区別せずにぶつかる）
	// 名前が orchestrator のリポ → <owner>-orchestrator
}
```

`internal/infra/filestore/task_test.go` に足す:

```go
func TestPromoteSoloMVPStateRoundTrip(t *testing.T) {
	// testdata/state-solo-mvp.json を読んだソロのタスクを Promote して保存し、読み直す。
	// Mode、Orchestrator、Checkouts（ソロのエージェントのものが先頭）が同じで、FindByAgent でオーケストレーターから引ける
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/domain/task/ ./internal/infra/filestore/` / Expected: FAIL（`PlanAdded`、`Promote` が無い）
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/domain/... ./internal/infra/filestore/` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: ソロのタスクを、オーケストレーターとチェックアウトを持つ形にする"`

---

### Task 3: アプリからの知らせと、会話の要約（domain/timeline）

**Files:**
- Modify: `internal/domain/timeline/event.go`（`FromApp`、`Prompt`）
- Modify: `internal/domain/timeline/item.go`（`ToolHandoff` と、`build` の送り手 `FromApp` の扱い）
- Create: `internal/domain/timeline/digest.go`
- Test: `internal/domain/timeline/event_test.go`、`item_test.go`、`digest_test.go`

**Interfaces:**
- Produces:
  - `const FromApp = "@tsumugi"`。`Event.Prompt()` は `From == FromApp` のとき「［tsumugi アプリより］本文」。
  - `const ToolHandoff = "tsumugi:handoff"`、`toolLabels` に「引き継ぎ」。
  - `BuildOrchestrator`: user の message で `From == FromApp` → `Tool{ID: "handoff:<i>", Name: ToolHandoff, Done: true, Text: ev.Text}` の作業の行（Peer は空）。ほかの送り手は 2a のまま。
  - `Build`（エージェントの会話）: user の message で `From == FromApp` → 2a と同じ message の項目（`From` が `FromApp`）。`IsOutgoing()` は false。
  - `func Digest(events []Event, agentName string) string`: 規則と上限は「ビルダーに任された点の決定」。上限は `digestItemLimit = 2000`、`digestLimit = 16000`（rune）。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPromptFromApp(t *testing.T) {
	ev := timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: timeline.FromApp, Text: "x"}
	// ev.Prompt() == "［tsumugi アプリより］x"
}

func TestBuildOrchestratorFoldsHandoff(t *testing.T) {
	// FromApp の user の message → ItemWork 1 つ、Tools[0].Name == ToolHandoff、Label() == "引き継ぎ"、Text が本文、Peer == ""
	// その後の利用者の message（From 空）は 2a のまま吹き出し
}

func TestBuildKeepsAppNotice(t *testing.T) {
	// エージェントの会話: FromApp の user の message → ItemMessage、From == FromApp、IsOutgoing() == false
}

func TestDigest(t *testing.T) {
	events := []timeline.Event{
		msg(timeline.RoleUser, "", "直して"), toolUse("Bash"), msg(timeline.RoleAssistant, "", "直しました"),
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "x", Text: "写し"}, // 宛先つきは入れない
	}
	// Digest(events, "structure") == "【利用者】\n直して\n\n【structure】\n直しました"
	// Digest(nil, "structure") == "（まだ会話はありません）"
}

func TestDigestCapsLength(t *testing.T) {
	// 3,000 文字の発言 1 件 → 2,000 文字 + "…（以下略）"
	// 1,500 文字の発言 20 件 → 全体が 16,000 文字以下、先頭が「（これより前の N 件は省きました）」、最後の発言が残る
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/domain/timeline/` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/domain/timeline/` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: アプリからの知らせの送り手と、昇格の引き継ぎに使う会話の要約"`

---

### Task 4: 昇格のユースケース（app/task）

**Files:**
- Create: `internal/app/task/promote.go`
- Modify: `internal/app/task/service.go`（`pick` が `CreateInput` でなく、タスク名とリポの選択を受けるようにする）
- Modify: `internal/app/task/tasktest/fake.go`（必要なら、git の失敗を仕込めるようにする）
- Test: `internal/app/task/promote_test.go`

**Interfaces:**
- Consumes: Task 2 の `PlanAdded`、`Promote`。2a の `Git`、`Dirs`、`Repository.Update`、`app.TaskChanged`
- Produces:
  - `type PromoteInput struct { Task task.ID; Repos []RepoChoice }`
  - `func (s *Service) Promote(ctx context.Context, in PromoteInput) (task.Task, error)`: タスクを引き、ソロでなければ `ErrConflict`。足すリポがあって `GhqRoot` がゼロ値なら `ErrConflict`（`Create` と同じ文）。`s.mu` の外で足すリポを `pick`（fetch、base、ブランチの検査。`NeedBaseError`、`FetchFailedError` はタスクを作るときと同じ）し、`s.mu` を取ってタスクを引き直し、ソロでなければ `ErrConflict`。`PlanAdded` で置き場所を決め、置き場所のディレクトリがあれば `ErrConflict`（「同じ名前のディレクトリがタスクの中にすでにあります: <dir>」）。足すリポごとに `AddDetachedWorktree` し、`Tasks.Update(fn: cur.Promote(o, cs))` で書き換え、`app.TaskChanged` を発行して、昇格したタスクを返す。足すリポが 0 個なら git には触れない。
  - 失敗の片付けは `func (s *Service) removeAdded(ctx context.Context, cs []task.Checkout) error`: cs の worktree を `RemoveWorktree(force)` し、それぞれのディレクトリを `Dirs.RemoveAll(c.Worktree)` で消す（作る前に無いことを確かめたディレクトリだけ）。タスクのディレクトリは消さない。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPromote(t *testing.T) {
	// ソロのタスク + 足すリポ github.com/kukv/br-cluster
	// 返り値は orchestrated、Checkouts の名前 = [<ソロのリポ>, br-cluster]、保存されている、TaskChanged を 1 回発行
	// git の呼び出し = Fetch(br-cluster) → DefaultBranch → BranchExists → AddDetachedWorktree(<タスク>/br-cluster)
	// ソロの worktree には SwitchCreate も Detach もしない
}

func TestPromoteWithoutRepos(t *testing.T) {
	// 足すリポ 0 個: git を 1 回も呼ばずに orchestrated になる
}

func TestPromoteTwiceConflicts(t *testing.T) {
	// 昇格したタスクをもう一度 Promote → ErrConflict、Fetch を呼ばない
	// 1 つ目の Fetch の最中に 2 つ目の Promote（足すリポ 0 個）が通ったあと、1 つ目は mu を取ってから ErrConflict を返し、worktree を作らない
}

func TestPromoteRollbackKeepsSoloWorktree(t *testing.T) {
	// 足すリポ 2 つで、2 つ目の AddDetachedWorktree が失敗 → 1 つ目の worktree を RemoveWorktree、1 つ目のディレクトリだけ RemoveAll
	// タスクのディレクトリとソロの worktree は RemoveAll しない、タスクはソロのまま
	// Update が失敗したときも同じく、足した worktree だけを消す
}

func TestPromotePickErrors(t *testing.T) {
	// fetch の失敗 → *FetchFailedError（足すリポだけを並べる）、デフォルトブランチが分からない → *NeedBaseError、
	// タスク名のブランチが足すリポにある → ErrConflict、置き場所のディレクトリがある → ErrConflict、
	// 足すリポがあって GhqRoot がゼロ値 → ErrConflict。どれも worktree を作らない
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/app/task/` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**（`Create` のテストが変わらず通るように `pick` を寄せる）
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./internal/app/task/` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: ソロのタスクに足すリポの worktree を作り、オーケストレーターのいるタスクにする"`

---

### Task 5: 引き継ぎ（app/orchestration）と `ws_ls` の文

**Files:**
- Create: `internal/app/orchestration/handoff.go`（`Handoff`、`handoffText`、`noticeText`）
- Modify: `internal/app/orchestration/service.go`（`Deps` に `Timeline`、`MembersText`）
- Modify: `internal/wsproto/wsproto.go`（`Response.Text` を足し、`Members` と `Member` を消す）
- Modify: `internal/wsapi/server.go`（ls は `MembersText` の文を `Text` で返す）
- Modify: `internal/mcp/server.go`（ws_ls は `res.Text` をそのまま返す）
- Modify: `internal/app/orchestration/orchestrationtest/fake.go`
- Modify: `internal/app/session/manager.go`（`Enqueue`）
- Test: `internal/app/session/deliver_test.go`、`internal/app/orchestration/handoff_test.go`、`service_test.go`、`internal/wsapi/server_test.go`、`internal/mcp/server_test.go`、`internal/infra/filestore/timeline_test.go`、`outbox_test.go`

**Interfaces:**
- Consumes: Task 3 の `timeline.FromApp`、`timeline.Digest`。Task 4 が返す昇格したタスク。2a の `Sessions`
- Produces:
  - `func (m *Manager) Enqueue(ctx context.Context, id agent.ID, ev timeline.Event) error`（`session`）: `Deliver` と同じく `op` を取り、閉じている途中なら断り、宛先の時系列に記録して溜め置きに積む。起動はしない。溜めた分は、次に起動したときに `startAndFlush` が先に流す。
  - `orchestration.Sessions` に `Enqueue` を足す（実装は `*session.Manager`）。
  - `Deps` に `Timeline interface{ List(ctx context.Context, id agent.ID) ([]timeline.Event, error) }`（実装は `session.TimelineRepository` と同じ filestore）
  - `func MembersText(ms []Member) string`: 1 体 1 行で `<名前>: リポ <repo>、ブランチ <branch>、状態 <status>`。0 体なら「エージェントはいません」。
  - `func (s *Service) Handoff(ctx context.Context, t task.Task, firstMessage string) error`: t は昇格したタスク（エージェントは 1 体）。届ける順、停止中の扱い、失敗の扱い、文面は「ビルダーに任された点の決定」。②の本文は `handoffText(a.Name, MembersText(今の Members), Digest(Timeline.List(a.ID), a.Name))`。
  - `wsproto.Response` の `` Text string `json:"text,omitempty"` ``（ls の結果の文）

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestHandoffOrder(t *testing.T) {
	// 作業中のエージェント structure、最初の指示 "続けて"
	// Sessions の呼び出し = Deliver(structure, From=FromApp, 知らせの文) → Deliver(orchestrator, From=FromApp, 引き継ぎ) → Send(orchestrator, "続けて")
	// 引き継ぎの本文に「structure: リポ github.com/kukv/structure、ブランチ <タスク名>、状態 working」と、Digest の「【利用者】」が入る
}

func TestHandoffNoticeByStatus(t *testing.T) {
	// 停止中 → 知らせは Deliver でなく Enqueue（起こさない）。ターミナルで操作中 → Deliver する（ErrQueuedInTerminal でも成功）
	// 最初の指示が空 → Send しない
}

func TestHandoffFailureAfterPromotion(t *testing.T) {
	// 知らせの Deliver が失敗 → ログだけで、引き継ぎと Send は続ける
	// 引き継ぎの Deliver が ErrQueued を包む → 成功
	// 引き継ぎの Deliver が記録の前に失敗 → ErrConflict、文に「オーケストレーターは付きましたが」と「オーケストレーターの会話で、続きを指示してください」
	// Send が失敗 → 同じ形の ErrConflict
}

func TestEnqueueDoesNotStart(t *testing.T) {
	// session: 停止中のエージェントに Enqueue → 記録と溜め置きに入り、CLI を起動しない。次の Send で、溜めた分が先に流れる
	// 閉じている途中（Retire 後）→ 断り、記録も溜め置きもしない
}

func TestMembersText(t *testing.T) {
	// 2 体 → 2 行。0 体 → "エージェントはいません"
}
```

`internal/infra/filestore/timeline_test.go` と `outbox_test.go` に、`From` が `timeline.FromApp` の記録を書いて読み直すと `From` がそのまま戻るテストを足す（`TestTimelineKeepsAppSender`、`TestOutboxKeepsAppSender`）。

`internal/wsapi/server_test.go` と `internal/mcp/server_test.go` の ls のテストは、応答の `Text` と、MCP のツールの結果の文が `MembersText` と同じになることを確かめる形に直す。

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/app/orchestration/ ./internal/wsapi/ ./internal/mcp/` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./internal/app/orchestration/ ./internal/wsapi/ ./internal/mcp/ ./internal/wsproto/` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: 昇格したオーケストレーターに会話の要約とエージェントの一覧を渡し、今のエージェントに知らせる"`

---

### Task 6: 画面との境界と配線（desktop、main.go）

**Files:**
- Modify: `internal/desktop/service.go`（`PromoteTask`）
- Modify: `internal/desktop/views.go`（`PromoteTaskInput`）
- Modify: `main.go`（`orchestration.Deps.Timeline` に filestore の時系列を渡す）
- Regenerate: `frontend/bindings/`（`mise run gen`）
- Test: `internal/desktop/service_test.go`

**Interfaces:**
- Consumes: Task 4 の `apptask.Service.Promote`、Task 5 の `orchestration.Service.Handoff`
- Produces:
  - `` type PromoteTaskInput struct { TaskID string `json:"taskId"`; Repos []RepoInput `json:"repos"`; FirstMessage string `json:"firstMessage"` } ``
  - `` type PromoteResultView struct { Task TaskView `json:"task"`; Warning string `json:"warning"` } ``
  - `func (s *Service) PromoteTask(in PromoteTaskInput) (PromoteResultView, error)`: 入力を値オブジェクトにし（リポの変換は `createInput` と同じ部分を関数に寄せて使う）、`Tasks.Promote`（失敗はそのままエラー）、続けて `Orchestration.Handoff(ctx, t, strings.TrimSpace(in.FirstMessage))`。Handoff の失敗はログに残し、その文を `Warning` に入れて成功で返す。`Task` は昇格したタスクの `TaskView`（`Agents` の先頭がオーケストレーター）。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestPromoteTask(t *testing.T) {
	// ソロのタスクの ID と足すリポ 1 つ → TaskView.Solo == false、Agents[0].Role == "orchestrator"、Agents[1] が元のエージェント
	// 壊れた TaskID → validation、足すリポのパスが壊れている → validation、ソロでない → conflict
}

func TestPromoteTaskWarning(t *testing.T) {
	// 引き継ぎの Deliver が記録の前に失敗する → エラーなし、Task は昇格した形、Warning に「オーケストレーターは付きましたが」
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/desktop/` / Expected: FAIL
- [ ] **Step 3: Produces を実装し、`main.go` を配線し、`mise run gen` を流す**
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run test && mise run lint && mise run gen && git diff --exit-code frontend/bindings` / Expected: PASS、生成物の差分はコミットに入れたものだけ
- [ ] **Step 5: Commit** — `git commit -m "feat: 画面からソロのタスクを昇格できるようにする"`

---

### Task 7: オーケストレーターの skill と設計書

**Files:**
- Modify: `internal/infra/plugin/files/skills/orchestrator/SKILL.md`
- Modify: `docs/design.md`（6.2 節、6.3 節の 1-2、6.7 節、8 節の 2）
- Test: `internal/infra/plugin/plugin_test.go`（skill の中身を確かめるテストがあれば、それが通ること）

- [ ] **Step 1: skill に「ソロから引き継いだとき」の節を足す**。中身: 最初に「［tsumugi アプリより］」で引き継ぎが届く。そこに書かれたエージェントはもう動いていて、続きの指示は `ws_msg` で送る。同じリポに `ws_spawn` するのは、並べて進められる別の作業があるときだけ。会話の要約は本文だけなので、作業の中身が要るときはエージェントに `ws_msg` で聞く（自分で調べ直さない）。利用者の指示が無ければ、引き継いだことを 2〜3 文で利用者に伝えて待つ。
- [ ] **Step 2: 設計書を直す**。6.2 節に足すリポの名前の規則、6.3 節の 1-2 に入口（ツリーの「＋」と 1 つのダイアログ、足すリポは 0 個でもよい、最初の指示は任意）、引き継ぎの中身と届ける順、今のエージェントへの知らせ、失敗したときの扱い、6.7 節のツリーに「＋」、7 節の表に「`--resume` に新しい `--append-system-prompt` を渡しても、セッションを始めたときの値のまま」（Task 1 の試作）、8 節の 2b に「済み」とこの計画へのリンク。利用者が決めたことには「利用者の判断」と付ける。
- [ ] **Step 3: 確かめる** — Run: `go test ./internal/infra/plugin/` / Expected: PASS
- [ ] **Step 4: Commit** — `git commit -m "docs: ソロからの昇格の決まりを設計書と skill に書く"`

---

### Task 8: リポを選ぶ部品を `NewTaskDialog` から分ける

昇格のダイアログでも同じ選び方（候補のチェック、ghq の検索、選んだ一覧、`need_base` のブランチ、`fetch_failed` の帯）を使うので、部品に分ける。`NewTaskDialog` の振る舞いは変えない。

**Files:**
- Create: `frontend/src/features/task/RepoPicker.tsx`（`RepoPicker`、`FetchFailedBanner`、`BaseChoice` の型。`GhqSearch` と `BaseChoiceField` をここへ移す）
- Create: `frontend/src/features/task/useRepoSelection.ts`（選んだリポと `bases` の state、`select`、`selectWithin`、`remove`、`chooseBase`、`basesReady`）
- Modify: `frontend/src/features/task/NewTaskDialog.tsx`
- Create: `frontend/src/features/task/RepoPicker.stories.tsx`
- Test: `frontend/src/features/task/NewTaskDialog.test.tsx`（変えずに通ること）

**Interfaces:**
- Produces:
  - `function useRepoSelection(onChange: () => void): { selected: string[]; bases: Record<string, BaseChoice>; select(next: string[]): void; selectWithin(options: string[], next: string[]): void; remove(repo: string): void; chooseBase(repo: string, base: string): void; askBase(repo: string, candidates: string[]): void; basesReady(repos: string[]): boolean }`（`onChange` は選び直したときに呼ぶ。ダイアログは `mutation.reset()` を渡す）
  - `function RepoPicker(props: { label: string; candidates: string[]; exclude: string[]; selection: ReturnType<typeof useRepoSelection>; needBase: ApiError | null; disabled: boolean; searchRef: Ref<HTMLInputElement>; emptyHint: string }): JSX.Element`（`exclude` は候補にも検索にも出さないリポ。昇格では今のリポ）
  - `function FetchFailedBanner(props: { error: ApiError; retryLabel: string; canRetry: boolean; onRetry?: () => void }): JSX.Element`（`onRetry` が無ければボタンを出さない）

- [ ] **Step 1: 分ける前に、今のテストが通ることを確かめる** — Run: `cd frontend && npx vitest run src/features/task` / Expected: PASS
- [ ] **Step 2: 部品に分け、`NewTaskDialog` から使う**
- [ ] **Step 3: 同じテストが変えずに通ることを確かめる** — Run: `mise run web-test && mise run web-lint` / Expected: PASS
- [ ] **Step 4: `RepoPicker.stories.tsx` に、候補あり、候補なし、ブランチを聞かれた、の 3 つを置き、Storybook で見る** — Run: `cd frontend && npm run build-storybook` / Expected: 成功
- [ ] **Step 5: Commit** — `git commit -m "refactor: リポを選ぶ部品をタスク作成のダイアログから分ける"`

---

### Task 9: アプリからの知らせと引き継ぎの行の見え方

**Files:**
- Modify: `frontend/src/features/workspace/agentStatus.ts`（`appSender`）
- Modify: `frontend/src/features/conversation/ConversationPane.tsx`、`ConversationPane.test.tsx`、`ConversationPane.stories.tsx`
- Modify: `frontend/src/features/conversation/summary.ts`、`summary.test.ts`
- Modify: `frontend/src/features/conversation/WorkGroup.tsx`、`WorkGroup.test.tsx`、`WorkGroup.stories.tsx`
- Modify: `frontend/src/testing/samples.ts`

**Interfaces:**
- Consumes: Task 3 の `FromApp`（`"@tsumugi"`）と `ToolHandoff`（Go が `label` を「引き継ぎ」、`peer` を空、`text` を本文にして渡す）
- Produces:
  - `export const appSender = "@tsumugi"`（`agentStatus.ts`）
  - `ConversationPane`: user の message で `from === appSender` なら、吹き出しでなく `ml-11 max-w-[620px]` の `Banner tone="info"` に本文を出す。
  - `toolHead`: `peer` が空なら本文の頭だけを返す（前に空白を付けない）。
  - `WorkGroup` の `RelayText`: 開いている間の頭は、`peer` があれば相手の名前、空なら本文の頭のまま（空のボタンにしない）。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("アプリからの知らせは吹き出しでなく案内にする", () => {
  // ConversationPane: from が "@tsumugi" の user の message → 「あなた」の名前が付かず、本文が出る
});

test("相手の無いやり取りの行は、本文の頭から始まる", () => {
  // toolHead({ peer: "", text: "このタスクは…" }) が "このタスクは…" で始まる
  // WorkGroup: 引き継ぎの行を開いても、頭の文が空にならず、本文の全体が出る
});
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `cd frontend && npx vitest run src/features/conversation` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run web-test && mise run web-lint` / Expected: PASS
- [ ] **Step 5: Storybook で、`WorkGroup`（引き継ぎの行をたたんだ・開いた）と `ConversationPane`（アプリからの知らせ）を見て確かめる** — Run: `cd frontend && npm run build-storybook` / Expected: 成功
- [ ] **Step 6: Commit** — `git commit -m "feat: アプリからの知らせを案内として出し、引き継ぎを作業の行にする"`

---

### Task 10: ツリーの「＋」と昇格のダイアログ

**Files:**
- Modify: `frontend/src/ui/TreeItem.tsx`（`action` を足す）
- Modify: `frontend/src/ui/TreeItem.stories.tsx`
- Modify: `frontend/src/features/workspace/WorkspaceTree.tsx`、`WorkspaceTree.stories.tsx`、`WorkspaceTree.test.tsx`
- Create: `frontend/src/features/task/PromoteTaskDialog.tsx`、`PromoteTaskDialog.stories.tsx`、`PromoteTaskDialog.test.tsx`
- Modify: `frontend/src/app/Shell.tsx`、`Shell.test.tsx`
- Modify: `frontend/src/api/client.ts`、`client.test.ts`（`promoteTask`）
- Modify: `frontend/src/testing/fakeApi.ts`、`frontend/src/testing/samples.ts`

**Interfaces:**
- Consumes: Task 6 の `PromoteTask` と `PromoteResultView` の生成物、Task 8 の `RepoPicker`、`useRepoSelection`、`FetchFailedBanner`
- Produces:
  - `api.promoteTask(input: PromoteTaskInput): Promise<{ task: TaskView; warning: string }>`（`createTask` と同じエラーの変換）
  - `TreeItem` の `action?: ReactNode`: 渡すと、行を `group` の枠で包み、行のボタンの右端に `action` を重ねる（ボタンの中に入れない。入れ子のボタンは不正なため）。`action` があるときは、行の右に `action` の幅だけ余白を取り、長いタスク名が `action` の下に潜らないようにする（名前は余白の手前で切る）。`action` は行にマウスを乗せたとき、行か `action` にフォーカスがあるときだけ見せる（`opacity`。`hidden` にしない。キーボードで届くように）。
  - `WorkspaceTree` の `onAddAgent: (task: TaskView) => void`。ソロのタスクの行にだけ、`IconButton`（`lucide-react` の `Plus`、`label` 「エージェントを追加」）を `action` に渡す。
  - `PromoteTaskDialog({ task, onOpenChange, onPromoted })`: `task` が null なら描かない。中身は「ビルダーに任された点の決定」の流れで、文言は次のとおり。
    - 題: 「エージェントを追加」
    - 説明: 「オーケストレーターを付けます。<エージェント名> はそのまま、オーケストレーターの配下に入ります。オーケストレーターを付けたタスクは、ソロに戻せません。」
    - リポ: `RepoPicker`（`label` 「足すリポ（任意）」、候補はワークスペースの候補リポ、`exclude` は今のリポ、`emptyHint` 「選ばなければ、今のリポだけでオーケストレーターを付けます。」）
    - 指示: `TextArea`（「オーケストレーターへの最初の指示」、hint 「空なら、オーケストレーターはこれまでの会話を読んで、指示を待ちます」）
    - ボタン: 「キャンセル」「追加する」。取得できなかったリポがあれば `FetchFailedBanner`（「外して追加する」）。
    - 成否によらずツリーを取り直す（`onSettled`）。成功したら閉じて `onPromoted(task)` し、`warning` が空でなければ `showNotice(warning)`。失敗したら閉じずに理由を出す。
  - `Shell`: `onAddAgent` で開き、`onPromoted` で選択をそのタスクの `agents[0]`（オーケストレーター）に移す。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("ソロのタスクの行にだけ「エージェントを追加」がある", () => {
  // samples のソロのタスクとオーケストレーターのいるタスク → 「エージェントを追加」のボタンは 1 つ。押すと onAddAgent(ソロのタスク)
});

test("リポを足さずに追加すると、昇格してオーケストレーターの会話を開く", async () => {
  // PromoteTaskDialog: 「追加する」→ api.promoteTask({ taskId, repos: [], firstMessage: "" })、onPromoted が呼ばれる
});

test("足すリポと最初の指示を送る。今のリポは候補に出ない", async () => {
  // 候補 2 つのワークスペースで、今のリポは出ず、もう 1 つを選んで指示を書く → repos: [{ repo, base: "" }]、firstMessage が送られる
});

test("ブランチを聞かれたら選んでから追加できる / 取得できなかったリポを外して追加できる", async () => {
  // need_base → ブランチの欄が出て、選ぶまで「追加する」は押せない
  // fetch_failed → 帯と「外して追加する」。押すと取得できたリポだけで送る
});

test("失敗してもツリーを取り直し、理由を出す", async () => {
  // promoteTask が conflict で失敗 → ["tree"] を取り直し、理由の文が role=alert で出る、ダイアログは閉じない
});

test("引き継ぎを渡せなかったら通知を出す", async () => {
  // promoteTask が warning つきで成功 → ダイアログが閉じ、onPromoted が呼ばれ、warning の文が通知に出る
});
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `cd frontend && npx vitest run` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run web-test && mise run web-lint && (cd frontend && npm run build && npm run build-storybook)` / Expected: PASS
- [ ] **Step 5: Storybook で次の状態を見て確かめる**: `TreeItem`（`action` あり・マウスを乗せた・フォーカスした・長い名前）、`WorkspaceTree`（ソロとオーケストレーターのいるタスクが並ぶ）、`PromoteTaskDialog`（初め、候補なし、リポを選んで指示を書いた、ブランチを聞かれた、取得できなかった、追加中、失敗）。
- [ ] **Step 6: Commit** — `git commit -m "feat: ツリーのタスクの行の「＋」から、ソロのタスクにエージェントを追加する"`

---

### Task 11: 通しの確認

- [ ] **Step 1: 全体の検査** — Run: `mise run test && go test -race ./... && mise run lint && mise run web-lint && mise run web-test && mise run gen && git diff --exit-code frontend/bindings && (cd frontend && npm run build && npm run build-storybook) && mise run package` / Expected: すべて成功
- [ ] **Step 2: 実機（.app）で画面を確かめる**（コントローラーが自分で撮って確かめる。手順は記憶の verify-tsumugi-ui-myself）: ソロのタスクの行にマウスを乗せると「＋」が出る、オーケストレーターのいるタスクには出ない、長いタスク名でも「＋」と名前が重ならない、ダイアログの初めの状態、昇格したあとのツリー（オーケストレーターが先頭）と会話の見出し。
- [ ] **Step 3: 利用者に実機で確かめてもらう手順を PR に書く**:
  1. ソロのタスクで 2〜3 往復話してから、「＋」→ リポを足さず、指示を空にして「追加する」。オーケストレーターの会話が開き、作業の「引き継ぎ」の行を開くと、要約とエージェントの一覧が読める。オーケストレーターは引き継いだことを伝えて待つ。
  2. エージェントの会話を開くと、アプリからの知らせが案内として出ている。オーケストレーターに「状況を聞いて」と頼むと、エージェントが `ws_msg` で答え、オーケストレーターの作業の行に届く。
  3. 別のソロのタスクで、エージェントが作業中に「＋」→ リポを 1 つ足し、指示を書いて「追加する」。足したリポの worktree ができ、オーケストレーターが指示どおりに `ws_spawn` する。エージェントの作業は止まらない。
  4. オーケストレーターに、元のリポに 2 体目を頼む。`<名前>-2` ができる。
  5. 昇格したタスクを閉じる。全部の worktree が消える。
- [ ] **Step 4: push して PR を作る**（PR の本文に、変えたこと、確かめたこと、利用者に確かめてもらう手順、確認事項を書く）
