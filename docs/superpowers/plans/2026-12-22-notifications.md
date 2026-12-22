# 返事待ちの通知と Dock のバッジ（作る順番 2c）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** エージェントかオーケストレーターが利用者の返事（許可確認か質問）を待ったら、macOS の通知を出し、Dock のアイコンに返事待ちの件数を出す。通知を押すと、その会話のその位置が開く。

**Architecture:** `app/attention.Watcher` が `app.Publisher` として記録のイベントを受け、返事待ちの一覧を持つ。`Publish` は一覧を変えて合図するだけで待たず、1 つの goroutine が「いまの一覧」と「知らせ済みの一覧」の差から、通知を出す・消す・バッジを変える。macOS の部分は `internal/desktop` が Wails v3 付属の `notifications` と `dock` を包み、app の interface を満たす。

**Tech Stack:** 前段と同じ（Go 1.27.5、Wails v3.1.0、React + TypeScript、TanStack Query、Vitest、golangci-lint）。通知とバッジは Wails v3.1.0 に入っている `pkg/services/notifications` と `pkg/services/dock` を使い、新しい依存は足さない。

**Spec:** `docs/design.md`（6.6 節「返事待ちの知らせ方」、6.7 節、6.9 節、8 節の 2c。2 節の「OS によって変わる部分は小さな境界の内側に」）

**前段の計画:** `docs/superpowers/plans/2026-12-21-promotion.md`

## この計画の範囲

- **入れる**: 返事待ちの通知、押したときの移動、Dock のバッジ、返事待ちの件数を正しく保つための直し 2 つ（Task 2）。
- **入れない**: ターンの終わりやエラーの通知、通知の中の「許可」「拒否」ボタン、通知の設定画面（止めたいときは macOS の設定で止められる）、Windows 用の実装。

## 設計書で決まっていること（利用者の判断）

- 通知とバッジの両方を出す。バッジは返事待ちの件数。
- 通知を押すと、その会話のその位置を開く。
- 今まさに見ている会話で起きたときは、通知を出さない。

## ビルダーに任された点の決定

- **件数の数え方**: エージェントの数ではなく、返事を待っている確認の数。1 体が 2 件待っていれば 2。0 ならバッジを消す。見ている会話の分も数える。
- **「今まさに見ている」**: アプリの窓が前面（キーウィンドウ）で、かつその会話を選んでいること。どちらかが欠ければ通知を出す。見ていて通知を出さなかった確認は、あとで会話を離れても通知しない（バッジには残る）。
- **通知の文面**: 題は `<タスク名> / <名前>`（オーケストレーターは「オーケストレーター」）。本文は、許可確認なら「<道具の名前> の実行の許可を求めています」、質問なら「質問があります: <1 つ目の質問の文>」。コマンドの中身は出さない（画面に出しっぱなしになり、秘密の値が混ざりうるため。中身は押して開いた会話で読む）。音は macOS の既定。
- **通知を消すとき**: 返事をしたか、確認が無効になったとき。アプリの終了時と起動時には、残っている通知を全部消す（プロセスが止まると確認は無効になる。6.9 節）。
- **通知の許可**: 起動時に 1 回、macOS に求める（返事を待つあいだ、ほかの処理は止めない）。断られたら通知は出さず、ログに残すだけにする。バッジとツリーの印は動く。（追記: 許可が無いときにバッジが見えるかは確かめていない。Task 1 の結果を参照。）（追記: 断られたという結果はログに残すだけで、通知はその後も送るように変えた。あとから許可されることがあるため。）
- **通知が使えないとき**: Wails のサービスとしては登録しない。登録すると、起動の失敗（バンドル ID の無い実行など）でアプリ全体が起動しなくなるため（`application.go` の `startupService`）。`desktop.Notifier` が自分で `ServiceStartup` を呼び、失敗したら以後の呼び出しを何もしないものにする。バインディングにも出ない。
- **止まらないこと**: `Publish` は `session.Manager` の mutex の中で呼ばれるので、Wails も保存先も呼ばない。バッジの設定は Wails がメインスレッドを `dispatch_sync` で待つので、必ず Watcher の goroutine から呼ぶ。終了時の `Close` はメインスレッドで呼ばれるため、goroutine の終わりを 1 秒までしか待たない（`desktop.Publisher.Close` と同じ）。
- **押したとき**: 窓を出して前面にし、Wails のイベント `attention:open` に `{taskId, agentId, requestId}` を載せる。画面はその会話を選び、確認のカードを中央まで送る。ダイアログを開いていても閉じない（書きかけを失わないため。後ろの会話だけが変わる）。（追記: ダイアログを開いているあいだは、カードまで送るだけでフォーカスは移さない。「新しいタスク」のワークスペースも、開いたときのまま変えない。）

## Global Constraints

- 前段までの Global Constraints を全部守る。とくに: `~/.claude/` 以下とリポの中に書かない。画面の文言、コメント、コミットメッセージは日本語。
- Wails を import するのは `internal/desktop` と `main.go` だけ。`internal/app` は `domain` と `app` だけを import する。
- `build/` と `Taskfile.yml` に手を入れない。
- `internal/desktop` の公開メソッドを変えたら `mise run gen` の生成物もコミットする。
- 並行処理を触る Task は `go test -race ./...` も流す。Go のカバレッジは 80% 以上。
- テストと確認で、利用者の `~/Library/Application Support/tsumugi/` と `~/dev/workspaces/` に書かない。
- コミットは署名つき。

## Review Focus

1. **許可を待っているあいだに「止める」を押す**: 確認は無効になり、バッジと通知が消える。待ちが残り続けない。→ Task 2 の `TestCancelledPermissionExpires`。
2. **1 体が 2 件待っていて、1 件だけ答える**: バッジは 1 になり、ツリーの「返事待ち」は消えない。→ Task 2 の `TestStaysWaitingWhileAnotherIsPending`、Task 3 の `TestBadgeCountsRequests`。
3. **許可を断られている、またはバンドルでない実行**: アプリは普段どおり動き、バッジも出る。（追記: バッジが実際に見えるかは確かめていない。テストで確かめるのは、件数を設定する呼び出しまで。）→ Task 3 の `TestNotifyFailureKeepsBadge`、Task 4 の `TestNotifierUnavailable`。
4. **確認が出た直後に答える**: 答えたあとに、古い通知が出たり残ったりしない。→ Task 3 の `TestResolvedBeforeNotify`。
5. **長い会話で、下の方以外にある確認の通知を押す**: 「いちばん下を見せる」動きに負けず、その確認が見える。→ Task 6 の「通知から開くと、その確認まで送る」。

---

### Task 1: 本物の CLI と本物の通知で前提を確かめる

**Files:**
- Create: `docs/fixtures/notification-spike/README.md`、`docs/fixtures/notification-spike/run.py`、`docs/fixtures/notification-spike/app/main.go`

**Interfaces:**
- Produces: README に次の答え。
  1. 許可を待っているあいだに `interrupt` を送ると、CLI は `control_cancel_request`（`request_id` つき）を出すか。前後の行の順。
  2. 1 回の応答で確認の要る道具を 2 つ呼ばせると、`can_use_tool` は 2 件同時に届くか、1 件ずつか。
  3. ad-hoc 署名の `.app` で、通知の許可を求められるか。通知が出て、押すと `OnNotificationResponse` が呼ばれるか。`dock` のバッジが出るか。

- [ ] **Step 1: `run.py` を書く**（`docs/fixtures/promotion-spike/run.py` と同じ作り。作業場所は一時ディレクトリの git リポ、`--permission-mode default`）
- [ ] **Step 2: 動かす** — Run: `python3 -I docs/fixtures/notification-spike/run.py` / Expected: 1 と 2 の該当行が出る
- [ ] **Step 3: 通知の最小のアプリを作る**: 起動時に許可を求め、通知を 1 件出し、バッジを 2 にし、押されたら標準エラーに ID を出す。バンドル ID は本体と分けて `com.github.kukv.tsumugi.spike`。`.app` は一時ディレクトリに組み、`codesign --force --deep --sign -` で署名する。
- [ ] **Step 4: `open` で起動して確かめる**（許可のダイアログは利用者に押してもらう。始める前にそう伝える）
- [ ] **Step 5: README に結果を書く**（ホームディレクトリのパス、MCP サーバー名、メールアドレスは消す）。1 で `control_cancel_request` が出ないか、3 で通知が出なければ、コントローラーに知らせて止まる（Task 2 か Task 4 の決定が変わるため）。
- [ ] **Step 6: Commit** — `git commit -m "docs: 中断したときの許可確認と、macOS の通知の動きを試作で確かめる"`

---

### Task 2: 返事待ちの出入りを正しくする

いまは、CLI が取り下げた確認が待ちに残り、2 件のうち 1 件に答えるとツリーの「返事待ち」が消える。どちらもバッジの件数とツリーの食い違いになるので、先に直す。

**Files:**
- Modify: `internal/infra/claude/protocol.go`、`internal/domain/agent/transition.go`、`internal/app/session/manager.go`
- Test: `internal/infra/claude/protocol_test.go`、`internal/domain/agent/transition_test.go`、`internal/app/session/manager_test.go`

**Interfaces:**
- Produces:
  - `control_cancel_request` の行 → `timeline.Event{Kind: KindPermissionResolved, RequestID: <request_id>, Outcome: OutcomeExpired}`
  - `func (s Status) Next(k timeline.Kind, pending bool) Status`: `pending` は「この記録のあとも返事待ちの確認が残っているか」。今の規則で working になるとき、`pending` なら waiting にする。idle と stopped、terminal は `pending` に左右されない。（追記: `turn_end` も、`pending` なら idle ではなく waiting にするように変えた。idle にすると、件数に入っている確認があるのに「返事待ち」の印が消えるため。「止める」を押したときは、確認の取り下げがターンの終わりより先に届くので idle になる。）
  - `Manager.handle` は、プロセスから届いた `KindPermissionResolved` で待ちを外す。待っていない ID なら保存も発行もしない（答えたのとすれ違ったとき、二重に記録しないため）。
  - `Manager.advance` は今の動きのまま（`Next(KindMessage, false)`）。（追記: 上の変更に合わせて `Next(KindMessage, <待ちが残っているか>)` にした。）

- [ ] **Step 1: 失敗するテストを書く**

```go
// protocol_test.go: 既存の行の読み取りテストの表に足す
// {"type":"control_cancel_request","request_id":"r1"} → permission_resolved、RequestID "r1"、OutcomeExpired

// transition_test.go: 既存の表に pending の列を足し、次の行を加える
// waiting + permission_resolved + pending=true  → waiting
// waiting + tool_result         + pending=true  → waiting
// waiting + permission_resolved + pending=false → working
// waiting + turn_end            + pending=true  → idle（追記: waiting に変えた）

func TestCancelledPermissionExpires(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)
	cancel := timeline.Event{Kind: timeline.KindPermissionResolved, RequestID: "r1", Outcome: timeline.OutcomeExpired}
	p.Emit(cancel)
	p.Emit(cancel) // 2 回目は記録しない
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd})
	e.waitStatus(t, agent.StatusIdle)
	// permissionItem("r1") が expired、保存した permission_resolved は 1 件、
	// RespondPermission("r1") は domain.ErrNotFound
}

func TestStaysWaitingWhileAnotherIsPending(t *testing.T) {
	// r1 と r2 を Emit → r1 に許可 → Status は waiting のまま → r2 に許可 → working
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/...` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./... && mise run lint` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "fix: 取り下げられた許可確認を待ちから外し、ほかの確認が残るあいだは返事待ちのままにする"`

---

### Task 3: 返事待ちを見張る（app/attention）

**Files:**
- Create: `internal/app/attention/watcher.go`、`internal/app/attention/watcher_test.go`、`internal/app/attention/attentiontest/fake.go`
- Create: `internal/domain/timeline/ask.go`、`internal/domain/timeline/ask_test.go`
- Modify: `internal/app/events.go`（`Publishers`）

**Interfaces:**
- Consumes: `app.AgentEventAppended`、`timeline.ParseQuestions`、`task.Task.Agent`
- Produces:

```go
// timeline: 許可確認の記録を、通知の 1 文にする
func (e Event) AskText() string

// app: 全部に順に発行する
type Publishers []Publisher
func (ps Publishers) Publish(e Event)

// attention
type Request struct { Task task.ID; Agent agent.ID; RequestID string }
type Notice struct { Request Request; Title, Body string }
type Notifier interface { Notify(n Notice) error; Withdraw(r Request) error }
type Badge interface { SetCount(n int) error } // 0 なら消す
type Tasks interface { FindByAgent(ctx context.Context, id agent.ID) (task.Task, error) }
type Deps struct { Tasks Tasks; Notifier Notifier; Badge Badge; Focused func() bool }

func NewWatcher(d Deps) *Watcher
func (w *Watcher) Publish(e app.Event)            // app.Publisher。待たない
func (w *Watcher) SetViewing(id agent.ID, ok bool) // 画面が出している会話。ok が false なら無し
func (w *Watcher) Start()                          // 差を反映する goroutine を立てる
func (w *Watcher) Close()                          // 1 秒まで待つ。Start の前でも、何度呼んでもよい
```

- **進め方**: `Publish` は `KindPermission` で一覧に足し、`KindPermissionResolved` で外して、容量 1 のチャネルに合図する（溜まっていれば捨ててよい。goroutine は毎回いまの一覧の全体を見るので、取りこぼさない）。goroutine は一覧の写しを取り、届いた順に、新しい確認は通知し（見ている会話なら知らせ済みにするだけ）、消えた確認のうち通知を出したものを `Withdraw` し、件数が変わっていれば `SetCount` を呼ぶ。通知の失敗はログに残して知らせ済みにする（繰り返さない）。`Focused`、`Tasks`、`Notifier`、`Badge` は mutex を持たずに呼ぶ。`SetCount` を通知より先に呼ぶ（通知は最大 5 秒かかるため）。
- 一覧の鍵は (agent.ID, RequestID)。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestAskText(t *testing.T) {
	// Bash の許可確認                       → "Bash の実行の許可を求めています"
	// AskUserQuestion（質問「どちらにしますか?」）→ "質問があります: どちらにしますか?"
	// 読めない AskUserQuestion              → "AskUserQuestion の実行の許可を求めています"
}

func TestNotifiesWaitingRequest(t *testing.T) {
	// ソロのタスク fix-login のエージェント structure に許可確認 r1
	// → Notice{Title: "fix-login / structure", Body: "Bash の実行の許可を求めています"}、Request に taskId・agentId・r1、バッジ 1
	// オーケストレーターなら Title は "fix-login / オーケストレーター"
}

func TestNoNotificationForViewedConversation(t *testing.T) {
	// 見ている会話 + Focused true  → 通知なし、バッジ 1
	// 見ている会話 + Focused false → 通知あり
	// 別の会話     + Focused true  → 通知あり
	// 見ていて出さなかったあと SetViewing(…, false) にしても、通知は出ない
}

func TestBadgeCountsRequests(t *testing.T) {
	// 同じエージェントの r1、r2 と別のエージェントの r3 → 3。r1 の解決 → 2 で、Withdraw は r1 だけ。全部解決 → 0
}

func TestResolvedBeforeNotify(t *testing.T) {
	// Start の前に r1 の確認と解決を Publish → Start しても通知なし、バッジの呼び出しなし
}

func TestNotifyFailureKeepsBadge(t *testing.T) {
	// Notify がエラー → バッジは 1。次の確認でも r1 をもう一度 Notify しない
}

func TestPublishDoesNotBlock(t *testing.T) {
	// SetCount が戻らないフェイクで 2000 件 Publish しても 1 秒以内に戻り、Close も 1.5 秒以内に戻る
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/app/attention/ ./internal/domain/timeline/` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./... && mise run lint` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: 返事待ちの確認を見張り、通知とバッジの出し方を決める"`

---

### Task 4: macOS の通知とバッジ（desktop）と配線

**Files:**
- Create: `internal/desktop/notifier.go`、`internal/desktop/notifier_test.go`
- Modify: `internal/desktop/service.go`、`service_test.go`（`SetViewing`、`Deps.Attention *attention.Watcher`）
- Modify: `main.go`、`frontend/bindings/`（生成）、`.claude/rules/go-architecture.md`、`.claude/rules/desktop-api.md`

**Interfaces:**
- Consumes: Task 3 の全部
- Produces:
  - `func NewNotifier(center Center, onOpen func(attention.Request)) *Notifier`。`Center` は Wails の `*notifications.NotificationService` のうち使うメソッドだけの interface（`ServiceStartup`、`RequestNotificationAuthorization`、`OnNotificationResponse`、`SendNotification`、`RemoveDeliveredNotification`、`RemoveAllDeliveredNotifications`）。
  - `func (n *Notifier) Start(ctx context.Context)`: 押されたときの受け手を登録 → `ServiceStartup` → 残っている通知を全部消す → 別の goroutine で許可を求める。`ServiceStartup` が失敗したらログに残し、以後の `Notify`・`Withdraw`・`Close` は center を呼ばずに nil を返す。
  - `Notify` の `NotificationOptions`: `ID` は `<agentId>/<requestId>`、`Data` は `taskId`・`agentId`・`requestId`、`ThreadID` は `taskId`。
  - `func (n *Notifier) Close()`: 残っている通知を全部消す。
  - 押されたときの受け手は、`Data` を `ParseID` で検証し、読めなければログだけ。macOS の delegate の中で呼ばれるので、`onOpen` は別の goroutine で呼ぶ。
  - `type DockBadge struct`（`attention.Badge`）: 0 なら `RemoveBadge`、それ以外は `SetBadge(strconv.Itoa(n))`。
  - `func (s *Service) SetViewing(agentID string) error`: 空なら「見ている会話なし」。
  - イベント `attention:open`、中身は `{taskId, agentId, requestId}`。
- **配線（main.go）**: `sessions` に渡す Publisher を `app.Publishers{publisher, watcher}` にする。`Focused` は `window.IsFocused`。`notifier.Start` と `watcher.Start` は窓を作ったあと、`wailsApp.Run()` の前に呼ぶ（それより前は `window` が無い）。`onOpen` は `window.UnMinimise()`、`window.Show()`、`window.Focus()`、`wailsApp.Event.Emit`。`PostShutdown` は `watcher.Close` → `notifier.Close` → `publisher.Close`。

- [ ] **Step 1: 失敗するテストを書く**

```go
func TestNotifierSend(t *testing.T) {
	// Notify → ID "<agentId>/r1"、Title と Body がそのまま、Data に 3 つの ID、ThreadID が taskId
	// Withdraw → 同じ ID で RemoveDeliveredNotification
}

func TestNotifierOpen(t *testing.T) {
	// Data を持つ応答 → onOpen に同じ Request が 1 回
	// Data が無い、ID が壊れている、Error つきの応答 → onOpen は呼ばれず panic しない
}

func TestNotifierUnavailable(t *testing.T) {
	// ServiceStartup がエラーの center → Notify、Withdraw、Close は nil かそのまま戻り、center のほかのメソッドは 1 度も呼ばれない
}

func TestSetViewing(t *testing.T) {
	// "" → nil。壊れた ID → domain.ErrValidation
}
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `go test ./internal/desktop/` / Expected: FAIL
- [ ] **Step 3: Produces と配線を実装する**
- [ ] **Step 4: ルールを直す**: go-architecture の interface の表に `attention.Notifier` / `attention.Badge`（`desktop`）と `attention.Tasks`（`infra/filestore`）を足し、desktop-api のイベントに `attention:open` を足す。
- [ ] **Step 5: 通ることを確かめる** — Run: `mise run gen && go test -race ./... && mise run lint && mise run build` / Expected: PASS。`frontend/bindings/` の差分は `SetViewing` だけ
- [ ] **Step 6: Commit** — `git commit -m "feat: 返事待ちを macOS の通知と Dock のバッジで知らせる"`

---

### Task 5: 見ている会話を Go に伝え、通知から会話を開く（画面）

**Files:**
- Modify: `frontend/src/api/client.ts`、`frontend/src/testing/fakeApi.ts`（`setViewing`）
- Modify: `frontend/src/app/agentEvents.ts`、`agentEvents.test.ts`、`useAgentEvents.ts`、`useAgentEvents.test.tsx`
- Modify: `frontend/src/app/Shell.tsx`、`Shell.test.tsx`、`.claude/rules/web-architecture.md`

**Interfaces:**
- Consumes: Task 4 の `SetViewing` と `attention:open`
- Produces:
  - `api.setViewing(agentId: string): Promise<void>`（会話が無ければ `""`）
  - `AgentEvent` に `{ type: "open"; taskId: string; agentId: string; requestId: string }`
  - `useAgentEvents(onOpen: (target: { taskId: string; agentId: string; requestId: string }) => void): void`。`open` ではクエリを無効にせず `onOpen` を呼ぶ。`onOpen` が毎回新しくても購読し直さない。
  - `Shell` の state `openTarget: { agentId: string; requestId: string } | null`（Task 6 が使う）
- `setViewing` は選んでいる会話が変わるたびに呼ぶ。失敗しても画面には出さない（通知が 1 つ余分に出るだけのため）。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("attention:open を open のイベントにする", () => {
  // connectWailsEvents: 中身つき → { type: "open", taskId, agentId, requestId }。null は無視
});
test("open ではクエリを取り直さず、onOpen を呼ぶ", async () => { /* tree と timeline の呼び出し回数は 1 のまま */ });
test("会話を選ぶと、見ている会話を伝える", async () => {
  // 初め setViewing("")、zitadel-tf を選ぶ → setViewing(<その ID>)
});
test("通知から開くと、ほかの会話を見ていてもその会話に変わる", async () => {
  // open を流す → 見出しがそのエージェントの会話になる
});
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `mise run web-test` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run web-test && mise run web-lint && (cd frontend && npm run build)` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: 通知を押したら、その会話を開く"`

---

### Task 6: その確認の位置まで送る（画面）

**Files:**
- Modify: `frontend/src/features/conversation/ConversationPane.tsx`、`ConversationPane.test.tsx`、`frontend/src/app/Shell.tsx`

**Interfaces:**
- Consumes: Task 5 の `openTarget`
- Produces: `ConversationPane` の `focusRequestId?: string | null` と `onFocused?: () => void`。`permission` と `question` の項目を包む `div` に `tabIndex={-1}` を付ける。時系列に `focusRequestId` の項目が出たら、`scrollIntoView({ block: "center" })` とフォーカスをその `div` に当て、`onFocused` を呼ぶ（`Shell` が `openTarget` を null に戻す。同じ通知の確認を後でまた開けるように）。
- いちばん下へ送る今の effect より後に当てる。`focusRequestId` があるあいだは、下へ送らない。時系列をまだ取り直しておらず項目が無ければ、出るまで待つ。

- [ ] **Step 1: 失敗するテストを書く**

```tsx
test("通知から開くと、その確認まで送る", async () => {
  // Element.prototype.scrollIntoView を差し替える（jsdom に無い）
  // 確認の後ろにもメッセージがある時系列 → 確認の div が document.activeElement、onFocused が 1 回
});
test("確認がまだ届いていなければ、届いてから送る", async () => {
  // 1 回目の timeline には無く、取り直した 2 回目にある → 2 回目のあとで当たる
});
test("focusRequestId が無ければ、いままでどおりいちばん下を見せる", async () => {});
```

- [ ] **Step 2: 落ちることを確かめる** — Run: `mise run web-test` / Expected: FAIL
- [ ] **Step 3: Produces を実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run web-test && mise run web-lint && (cd frontend && npm run build && npm run build-storybook)` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: 通知から開いたとき、返事を待っている確認まで送る"`

---

### Task 7: 設計書と通しの確認

**Files:**
- Modify: `docs/design.md`（6.6 節に「ビルダーに任された点の決定」の件数、文面、消すとき、許可を足す。7 節に Task 1 の結果。8 節の 2c を「済み」にし、この計画へリンクする）

- [ ] **Step 1: 設計書を直してコミットする** — `git commit -m "docs: 返事待ちの通知とバッジの決まりを設計書に書く"`
- [ ] **Step 2: 全体の検査** — Run: `mise run test && go test -race ./... && mise run lint && mise run web-lint && mise run web-test && mise run gen && git diff --exit-code frontend/bindings && (cd frontend && npm run build && npm run build-storybook) && mise run package` / Expected: すべて成功
- [ ] **Step 3: 実機（.app）で確かめる**（コントローラーが自分で撮って確かめる）: 許可の要るコマンドを頼み、①別のアプリを前面にすると通知とバッジ 1 が出る、②通知を押すと窓が前に出て確認のカードが見える、③答えるとバッジと通知が消える、④その会話を見ているときは通知が出ずバッジだけ出る、⑤待っているあいだに「止める」を押すとバッジが消える、⑥待ったままアプリを終了すると通知が残らない。
- [ ] **Step 4: push して PR を作る**（変えたこと、確かめたこと、利用者に確かめてもらう手順、確認事項を書く）
