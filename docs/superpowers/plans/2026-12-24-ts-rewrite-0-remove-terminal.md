# 段階 0: 「ターミナルで開く」を消す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go 版と画面から「ターミナルで開く」の機能を、関係する状態・設定・エラー・テストごと消す。

**Architecture:** 使う側から順に消し、各タスクの終わりで `go build ./...` と全テストが通る状態を保つ。順番は、画面と `internal/desktop` の口 → セッションとオーケストレーション → 設定 → domain の状態、の順。消すだけなので新しい規則は足さない。ただし、前の版の保存データ（`inTerminal`、`terminalCommand`）を読めることはテストで押さえる。

**Tech Stack:** Go 1.27.5、Wails v3.1.0、React、Vitest

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`（3 節、4 節の段階 0）

## Global Constraints

- 層と依存方向（desktop → app ← infra、domain はどこにも依存しない）は変えない。
- `internal/desktop` の公開メソッドとその型を変えたら `mise run gen` で `frontend/bindings/` を作り直してコミットする。手で直さない。
- 新しいドメインエラーや `code` を足さない。
- 消すのは「ターミナルで開く」に関わるものだけ。周りのコードやコメントを整えない。
- `ws_msg` の宛先が止まっていれば、今と同じく再開して届ける。届いていないメッセージを溜め置きに保存し、再起動しても失わない決まりは残す。
- 確かめるコマンド: `mise run test`、`mise run lint`、`mise run web-test`、`mise run web-lint`、`mise run gen` のあと `git diff --exit-code frontend/bindings`。

## Review Focus

1. 前の版の `state.json` に `"inTerminal": true` のエージェントが残っている → 読み込めて、停止中として出て、メッセージを送れば再開する（Task 4）。
2. 前の版の設定に `terminalCommand` が残っている → 読み込めて、置き場所は保たれ、置き場所を保存し直してもエラーにならない（Task 3）。
3. 設定のダイアログで何も変えずに「保存」を押す → 何も保存せずに閉じる（Task 1）。
4. 止まっているエージェントへの `ws_msg` → 今までどおり再開して届く。溜め置きに残ったまま止まらない（Task 2 は既存のテストで確かめる）。
5. タスクを閉じる → ターミナルを理由に断られることがなくなり、未コミットなどほかの理由でだけ断られる（Task 2 は既存のテストで確かめる）。

---

### Task 1: 画面と `internal/desktop` の口を消す

**Files:**
- Modify: `internal/desktop/service.go`（`OpenInTerminal`、`ReturnFromTerminal`、`SaveSettings` を消す。`Settings()` から `TerminalCommand` と `DefaultTerminalCommand` を外す）
- Modify: `internal/desktop/views.go`（`SettingsView` の `TerminalCommand` と `DefaultTerminalCommand` を消し、型の説明の `SaveSettings` の行を消す）
- Modify: `internal/desktop/service_test.go`、`internal/desktop/settings_test.go`、`internal/desktop/errors_test.go`（消したメソッドとフィールドのテストを消す）
- Regenerate: `frontend/bindings/`
- Modify: `frontend/src/api/client.ts`（`openInTerminal`、`returnFromTerminal`、`saveSettings` を `Api` と `createApi` から消す）、`frontend/src/api/client.test.ts`
- Delete: `frontend/src/features/conversation/TerminalBar.tsx`
- Modify: `frontend/src/features/conversation/ConversationPane.tsx`（`agent.status === "terminal"` の分岐と `TerminalBar` を消す）、`ConversationHeader.tsx`（`TerminalButton` と、それを出す行を消す）
- Modify: `frontend/src/features/settings/SettingsDialog.tsx`（ターミナルのコマンドの欄、「既定に戻す」、`save` の mutation を消す。保存は置き場所だけ）
- Modify: `frontend/src/testing/fakeApi.ts`、`frontend/src/testing/samples.ts`（消したメソッドとフィールド）
- Modify: 該当の `*.test.tsx` と `*.stories.tsx`（`ConversationHeader`、`ConversationPane`、`SettingsDialog`、`Composer`、`Shell`）

**Interfaces:**
- Produces: `SettingsView` は `{ repoRoots: string[]; workspaceRoot: string; ready: boolean }`。`Api` に `openInTerminal`・`returnFromTerminal`・`saveSettings` は無い。
- Go 側の `session.Manager.OpenInTerminal` / `ReturnFromTerminal` と `settings.Service.SaveTerminal` は、この時点ではまだ残る（Task 2・3 で消す）。

- [ ] **Step 1: 設定のダイアログの失敗するテストを書く**

`frontend/src/features/settings/SettingsDialog.test.tsx` に足す:

```tsx
test("何も変えずに保存すると、何も保存せずに閉じる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).not.toHaveBeenCalled();
});

test("ターミナルのコマンドの欄が無い", async () => {
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, { api: fakeApi() });
  await screen.findByRole("dialog", { name: "設定" });
  expect(screen.queryByRole("textbox", { name: "ターミナルを開くコマンド" })).toBeNull();
});
```

既存の「{script} のないコマンドを保存すると…」のテストは消す。

- [ ] **Step 2: 失敗することを確かめる**

Run: `cd frontend && npx vitest run src/features/settings/SettingsDialog.test.tsx`
Expected: FAIL（2 つ目は欄があるので落ちる）

- [ ] **Step 3: Go の口を消し、バインディングを作り直す**

`internal/desktop` から上の 3 メソッドと 2 フィールドを消し、そのテストを消す。Run: `mise run gen`

- [ ] **Step 4: 画面から消す**

上の Files の画面側を消す。`SettingsDialog` の `submit` は、置き場所を変えたときだけ `saveLocations` を呼び、終わったら閉じる。コメントの「ターミナルを開くコマンド」も直す。

- [ ] **Step 5: 全体を確かめる**

Run: `mise run test && mise run lint && mise run web-test && mise run web-lint && git diff --exit-code frontend/bindings`
Expected: すべて PASS、差分なし

- [ ] **Step 6: Commit**

```bash
git add internal/desktop frontend
git commit -m "feat: 画面から「ターミナルで開く」とターミナルのコマンドの設定を消す"
```

---

### Task 2: セッションとオーケストレーションから消す

**Files:**
- Delete: `internal/app/session/terminal.go`（`session.Terminal`）
- Modify: `internal/app/session/manager.go`
  - `Deps.Terminal`、`OpenInTerminal`、`ReturnFromTerminal`、`Restore`、`ErrInTerminal`、`ErrQueuedInTerminal` を消す
  - `Send` の `CanSend` の確認、`Deliver` の `IsTerminal` の分岐、`exited` の `IsTerminal` の分岐を消す（`exited` は常に stopped にする）
  - `retired` などのコメントの「OpenInTerminal」を消す
- Modify: `internal/app/session/cli.go`（`TerminalArgv` を interface から消す）、`internal/app/session/sessiontest/fake.go`（`TerminalArgv`、`Terminal`、`Open`、`Opens` を消す）
- Modify: `internal/app/session/manager_test.go`、`deliver_test.go`、`recover_test.go`（`TestOpenInTerminal*`、`TestDeliverQueuesWhileInTerminal`、`TestRetiredRefusesOpenInTerminal`、`TestReturnFromTerminalKeepsRetiredStopped`、`TestOpenInTerminalFindsLostSession`、`TestTerminalSurvivesRestart`、`TestOpenInTerminalFailureIsForgotten` を消す。ほかのテストの `Terminal:` の配線を外す）
- Modify: `internal/app/task/service.go`（`ErrAgentInTerminal`、`requireNoTerminal` とその呼び出し 2 か所を消す）、`internal/app/task/service_test.go`（`TestCloseAgentInTerminal`、`TestCloseOrchestratorInTerminal`、`TestCloseTerminalOpenedWhileRetiring` を消す）
- Modify: `internal/app/orchestration/service.go`（`ErrQueuedInTerminal` の分岐を消す。`ErrQueued` の扱いはそのまま）、`service_test.go`、`handoff_test.go`
- Modify: `internal/app/attention/watcher_test.go`（ターミナルの状態を使う箇所）
- Modify: `internal/wsapi/server.go`（`terminalNote` とその分岐）、`internal/wsapi/server_test.go`（`TestServerMessageQueuedInTerminalIsAccepted` を消す）
- Modify: `internal/infra/claude/process.go`（`TerminalArgv`）、`internal/infra/claude/protocol.go`（`TerminalArgs`）、`internal/infra/claude/protocol_test.go`（`TestTerminalArgs`、`TestTerminalArgsEmptyOmitsRestrictions`）
- Modify: `main.go`（`Terminal:` の配線、`sessions.Restore(ts)`、`session.Terminal` の確認の行）

**Interfaces:**
- Consumes: Task 1 の後の `internal/desktop`（`OpenInTerminal` を呼ばない）
- Produces: `session.Manager` に `OpenInTerminal` / `ReturnFromTerminal` / `Restore` は無い。`session.Deliver` が返すのは `nil`、`ErrQueued` を包んだエラー、そのほかのエラーだけ。

- [ ] **Step 1: 消す**

上の Files のとおり消す。`agent.StatusTerminal` と `Agent.InTerminal` はまだ残す（Task 4 で消す）が、ここから先は誰も設定しない。

- [ ] **Step 2: 止まっている宛先への配達が今までどおりかを確かめる**

Run: `go test ./internal/app/session/ -run 'Deliver|Send|Recover|Lost' -v`
Expected: PASS（止まっている宛先に Deliver すると起動して流す既存のテストが通る）

- [ ] **Step 3: 全体を確かめる**

Run: `mise run test && mise run lint`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add internal main.go
git commit -m "feat: セッションとオーケストレーションからターミナルで開く処理を消す"
```

---

### Task 3: ターミナルのコマンドの設定を消す

**Files:**
- Delete: `internal/infra/terminal/`（パッケージごと。テストも）
- Modify: `internal/app/settings/service.go`（`defaultTerminal`、`DefaultTerminal`、`SaveTerminal`、`Get` で既定を埋める処理を消す。`NewService(r Repository, d Dirs)` にする）、`internal/app/settings/service_test.go`（`TestGetFillsDefaultTerminal`、`TestSaveTerminalKeepsLocations` を消し、ほかのテストの引数を直す）
- Modify: `internal/domain/settings/settings.go`（`TerminalCommand`、`NewTerminalCommand`、`scriptPlaceholder`、`Settings.Terminal` を消す）、`settings_test.go`（`TestTerminalCommand`）
- Modify: `internal/infra/filestore/settings.go`（行の `TerminalCommand` を消す）、`settings_test.go`、`store_test.go`
- Modify: `main.go`（`appsettings.NewService` の第 3 引数、`terminal` の import）

**Interfaces:**
- Produces: `settings.Settings` は `{ Locations Locations }`。`appsettings.NewService(r Repository, d Dirs) *Service`。

- [ ] **Step 1: 前の版の設定を読めるテストを書く**

`internal/infra/filestore/settings_test.go` に足す:

```go
func TestSettingsIgnoresLegacyTerminalCommand(t *testing.T) {
	// 前の版が書いた settings を置き、読めて置き場所が保たれ、保存し直してもエラーにならないこと
	// 書き出す JSON の形は、既存のテストが使っている state.json / settings の書き方に合わせる
	// 中身: {"settings":{"terminalCommand":"open -a Terminal {script}","repoRoots":[<root>],"workspaceRoot":<ws>}}
	got, err := repo.Get(ctx)
	require no error; got.Locations.RepoRoots == [<root>]; got.Locations.WorkspaceRoot == <ws>
	err = repo.Save(ctx, got)
	require no error
}
```

（関数名とアサーションはこのとおり。テストの書き方は同じファイルの既存のテストに合わせる）

- [ ] **Step 2: 消す**

上の Files のとおり消す。

- [ ] **Step 3: 全体を確かめる**

Run: `mise run test && mise run lint`
Expected: PASS（Step 1 のテストを含む）

- [ ] **Step 4: Commit**

```bash
git add internal main.go
git commit -m "feat: ターミナルのコマンドの設定を消す"
```

---

### Task 4: エージェントの「ターミナルで操作中」の状態を消す

**Files:**
- Modify: `internal/domain/agent/agent.go`（`StatusTerminal`、`ParseStatus` のその値、`IsTerminal`、`CanSend`、`Agent.InTerminal`、`WithTerminal` を消す）、`agent_test.go`
- Modify: `internal/domain/agent/transition.go`（コメントの「terminal」）、`transition_test.go`
- Modify: `internal/infra/filestore/task.go`（行の `InTerminal` と、読むときの `WithTerminal`）、`task_test.go`（`TestAgentInTerminalRoundTrip` を下のテストに置き換える）
- Modify: `frontend/src/features/workspace/agentStatus.ts`（`terminal` の文言）、`frontend/src/ui/StatusGlyph.tsx`（`terminal` のアイコン）、`frontend/src/features/workspace/closeWorkspace.ts`（ターミナルの理由）と、それぞれの test と stories（`StatusGlyph.stories.tsx`、`Sidebar.stories.tsx`、`closeWorkspace.test.ts`、`CloseWorkspaceSheet.test.tsx`、`BarButton.stories.tsx`、`TextField.stories.tsx` のターミナルの例）

**Interfaces:**
- Produces: `agent.Status` は `stopped` / `starting` / `idle` / `working` / `waiting` だけ。

- [ ] **Step 1: 前の版の記録を読めるテストを書く**

`internal/infra/filestore/task_test.go`:

```go
func TestLegacyInTerminalAgentLoadsAsStopped(t *testing.T) {
	// 前の版が "inTerminal": true を書いたエージェントの state.json を置く(既存のテストの書き方に合わせる)
	got, err := tasks.Get(ctx, taskID)
	require no error
	a, err := got.Agent(agentID)
	require no error
	// 読めて、セッション ID は残る(再開できる)
	sid, ok := a.Session(); ok == true; sid == <書いた session_id>
}
```

- [ ] **Step 2: 消す**

上の Files のとおり消す。

- [ ] **Step 3: 全体を確かめる**

Run: `mise run test && mise run lint && mise run web-test && mise run web-lint && mise run gen && git diff --exit-code frontend/bindings`
Expected: PASS、差分なし

- [ ] **Step 4: 残りが無いことを確かめる**

Run: `grep -rn -i 'terminal\|ターミナル' --include='*.go' --include='*.ts' --include='*.tsx' internal main.go frontend/src`
Expected: 出力なし。出た行は、この機能と無関係なものか確かめる（`StatusGlyph` の lucide のアイコン名などが残っていれば消し忘れ）

- [ ] **Step 5: Commit**

```bash
git add internal frontend
git commit -m "feat: エージェントのターミナルで操作中の状態を消す"
```

---

### Task 5: 文書から消す

**Files:**
- Modify: `docs/design.md`（「ターミナルで開く」の記述を消す: 5.2 節の表の補足、6.4 節の起動前の確認と TerminalArgs、6.6 節の「ターミナルで開く」の項と表、6.7 節の画面のボタン、6.9 節の再起動の「ターミナルで操作中」、9 節の「ビルダーに任せること」の該当行。`grep -n 'ターミナル' docs/design.md` の行をすべて見る）。6.6 節の見出しの近くに「2026-12-24 に機能ごと消した（`docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md` 3 節）」と 1 行残す
- Modify: `.claude/rules/go-architecture.md`、`error-handling.md`、`go-domain.md`、`desktop-api.md`、`testing.md`、`web-ui.md`（`terminal`、`ErrInTerminal`、`ErrQueuedInTerminal`、`TerminalCommand`、`SaveSettings`、`CanSend` などの記述を消す）

- [ ] **Step 1: 消す**

- [ ] **Step 2: 残りを確かめる**

Run: `grep -n -i 'terminal\|ターミナル' docs/design.md .claude/rules/*.md CLAUDE.md README.md`
Expected: 消した経緯の 1 行と、外部のターミナルに無関係な行だけが残る

- [ ] **Step 3: Commit**

```bash
git add docs/design.md .claude/rules
git commit -m "docs: ターミナルで開く機能を消したことを設計書と決まりに反映する"
```
