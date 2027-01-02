# 画面の骨格の作り直し Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 全ワークスペースのタスクとエージェントの動きを 1 つの一覧で見渡せ、左端の列に機能を足していける画面にする。今ある機能は 1 つも減らさない。

**Architecture:** バックエンドには、グループ（ワークスペースの記録に一覧、タスクの記録に ID）と、会話の記録から畳み込む「今やっていること」を足す。画面は、シェルを「機能の列、一覧、会話、右のパネル」に組み直し、設定はその手前に出すポップアップにする。並べ方、絞り込み、幅の決まりは純粋な関数に出し、部品は描くだけにする。

**Tech Stack:** TypeScript、Bun、Electrobun RPC、zod、React、TanStack Query、Radix UI、Tailwind CSS v4、Vitest、bun:test

**Spec:** `docs/superpowers/specs/2027-01-03-app-layout-redesign-design.md`（以下「設計書」）

## Global Constraints

- 設計書 5 節の対応表の機能を 1 つも落とさない。載せられないものが見つかったら、作業を止めてリードに伝える（リードが利用者に聞く）。
- どの PR でも、マージした時点で今の機能がすべて使える。
- `CLAUDE.md` と、触るファイルに当たる `.claude/rules/*.md` に従う。色はトークンだけ、Radix は `ui/` の中だけ、クエリキーは `app/queryKeys.ts` だけ。
- 幅: 機能の列 60px、一覧 300px、右のパネル 290px、会話は 480px を下回らせない。
- グループの名前: 前後の空白を落として 1〜100 文字、制御文字は不可、同じワークスペースの中で大文字と小文字だけの違いも不可。
- 配色、フォント、会話の中身、右のパネルの中身は変えない。PR・Issue・relaydesk の項目は出さない。
- push の前に `testing.md` の「push の前に」を全部流す。コミットと PR は日本語。

## Review Focus

- **前の版のデータ**: グループの項目が無い `state.json` を開いても、全タスクが未分類で出る（Task 3 のテスト）
- **消えたグループを指すタスク**: 一覧から消えず、未分類に出る（Task 3、Task 6 のテスト）
- **設定に変更を残したまま押した通知**: 設定と入力が残り、後ろの会話だけが替わる（Task 2 のテスト）
- **絞り込み中にたたんであるワークスペース**: 中の当たったタスクが見え、消すと元のたたみ方に戻る（Task 6 のテスト）
- **設定に重なるダイアログ**: Esc で手前の 1 枚だけが閉じ、フォーカスが設定の元のボタンへ戻る（Task 2 のテスト）

## PR の分け方

| PR | Task | 前提 |
|---|---|---|
| A. モデルの指定 | 1 | なし |
| B. 設定のポップアップ | 2 | なし |
| C. グループと今やっていること（バックエンド） | 3、4 | なし |
| D. 機能の列と一覧 | 5、6、7、8 | A、B、C のマージ |
| E. 対応表の確かめと文書 | 9 | D のマージ |

A、B、C は触るファイルが重ならないので並べて進められる。`frontend/src/api/` と `testing/` に触るのは C だけ。

---

### Task 1: モデルの指定の行

**Files:**
- Modify: `frontend/src/features/conversation/Composer.tsx`、`frontend/src/features/model/ChoiceMenu.tsx`（`Trigger`）、`frontend/src/ui/CascadeMenu.tsx`（`panel` の幅と `Label`）
- Test: `frontend/src/features/conversation/Composer.test.tsx`、`Composer.stories.tsx`

- [ ] **Step 1: 失敗するテストを書く** — `test("モデルの指定は、送信ボタンの行とは別の行に出す")`: リードの会話で `getByRole("group", { name: "モデルの指定" })` の中に、名前が `リード:` と `エージェント:` で始まるボタンが 1 つずつあり、`送信` のボタンが無い。
- [ ] **Step 2: 落ちることを確かめる** — `cd frontend && bun run test src/features/conversation/Composer.test.tsx`。group が見つからず FAIL。
- [ ] **Step 3: 実装する** — `ModelPicker` を、`border-t border-line` で区切った入力欄の最後の行 `<div role="group" aria-label="モデルの指定">` に移し、`flex-wrap` にする。`Trigger` から `max-w-[240px]` と値の `truncate` を外し、`max-w-full text-left break-words`、高さは `min-h-[26px]`。`CascadeMenu` の一覧は `max-w-[260px]` を `max-w-[360px]` にし、項目の名前は切らずに折り返す。設定の初期値の欄も同じ `Trigger` を使うので、崩れないことを Story で見る。
- [ ] **Step 4: Story を足す** — 「長いモデル名」（`Opus 5.6（1M context）・最高` を両方のボタンに出す）。幅 480px と 780px で「…」が出ないことを目で確かめる。
- [ ] **Step 5: テストが通ることを確かめてコミットする** — `feat: モデルの指定を入力欄の下の行に移し、名前を省略せずに出す`

### Task 2: 設定のポップアップ

**Files:**
- Rewrite: `frontend/src/features/settings/SettingsDialog.tsx`（ポップアップの枠と分類、閉じるときと移るときの確かめ。前のテストの中身は各ページへ移す）
- Create: `frontend/src/features/settings/GeneralPage.tsx`、`LocationsPage.tsx`、`AIPage.tsx`、`RemotePage.tsx`、`WorkspacePage.tsx`（すべて同じディレクトリ。それぞれに Story）
- Modify: `frontend/src/ui/Dialog.tsx`（大きさの選択肢 `large`）、`frontend/src/app/Shell.tsx`、`frontend/src/app/useShellDialog.ts`（`settings` を外す）、`frontend/src/app/ShellDialogs.tsx`、`frontend/src/features/workspace/WorkspaceMenu.tsx`（「ワークスペースの設定」を足す）
- Test: `SettingsDialog.test.tsx`、`AIPage.test.tsx`、`WorkspacePage.test.tsx`、`frontend/src/app/Shell.test.tsx`

**Interfaces:**
- Produces:
  - `type SettingsPage = { kind: "general" | "locations" | "ai" | "remote" } | { kind: "workspace"; name: string }`
  - `SettingsDialog(props: { page: SettingsPage; onPage: (p: SettingsPage) => void; workspaces: WorkspaceView[]; onClose: () => void; onOpenDialog: (t: DialogTarget) => void; onOpenPolicy: (name: string) => void })`
  - 各ページは `onDirtyChange: (dirty: boolean) => void` を受ける。未保存のまま離れてよいかを聞くのは `DiscardDialog`（題「変更を破棄」、ボタン「キャンセル」「破棄」）で、`SettingsDialog` が、閉じるときと分類の移動の両方で使う

- [ ] **Step 1: 失敗するテストを書く**
  - `SettingsDialog`: 「分類に全般、置き場所、AI とモデル、リモート接続と、ワークスペースの名前が並ぶ」「変更したまま別の分類を押すと確かめ、キャンセルで値が残り、破棄で移る」「『閉じる』、Esc、外側のクリックで閉じ、変更があれば確かめる」「確かめを Esc で閉じると、確かめだけが閉じて、押したボタンへフォーカスが戻る」
  - `AIPage`: 今の `SettingsDialog.test.tsx` の AI のテストを全部移す（使えない AI の保存の失敗、動いている会話があるときの確かめ、閾値の範囲、Windows の理由）
  - `WorkspacePage`: 「spec の承認を押すと `setSpecReview("home-lab", false)` を呼ぶ」「Windows ではサンドボックスを押せず『サンドボックスなし』と出る」「方針を開くで `openPolicy`、方針を編集で `editPolicy`、名前を変更で `renameWorkspace`、削除で `closeWorkspace` のダイアログを開く」
  - 置き場所、残す数、リモート接続のオンオフのテストも、今の `SettingsDialog.test.tsx` から対応するページへ移す
  - `Shell`: 「設定から開いたダイアログは手前に出て、Esc でそれだけが閉じ、元のボタンへフォーカスが戻る」「変更を残したまま通知から開くと、設定と入力は残り、後ろの会話だけが替わる」「設定の間はショートカットが効かない」
- [ ] **Step 2: 落ちることを確かめる** — `cd frontend && bun run test src/features/settings src/app/Shell.test.tsx`
- [ ] **Step 3: ページを実装する** — `LocationsFields` と `AIFields` はそのまま使う。保存はページごとの「保存」。リモート接続のオンオフは「保存」、spec の承認とサンドボックスは押したらすぐ保存する。1 回の保存が 1 種類になるので、`SettingsDialog` にあった保存の順番の決まりは要らない。リモート接続のページには「リモート接続を開く」（オフなら押せない）を置く。グループの欄は Task 6 で足す。
- [ ] **Step 4: Shell につなぐ** — `const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null)`。null でないとき、ポップアップを出す。中から開くダイアログは `useShellDialog` が別に持ち、手前に重ねる。
- [ ] **Step 5: ほかのダイアログと同じに扱う** — 設定の間は `useShortcuts` の `busy` と会話の `dialogOpen` を `true` にする。会話は見ている扱いのままにし、`useViewing` は変えない。通知から会話を開いても設定を閉じない。
- [ ] **Step 6: ワークスペースのメニューに「ワークスペースの設定」を足す** — 今ある項目は残す（外すのは Task 8）。
- [ ] **Step 7: テスト、`web-lint`、`bunx tsc` を通してコミットする** — `feat: 設定を、会話の手前に出すポップアップにする`

### Task 3: グループの保存と操作

**Files:**
- Create: `backend/src/domain/workspace/group.ts`、`group.test.ts`
- Modify: `backend/src/domain/workspace/workspace.ts`、`backend/src/domain/task/task.ts`、`backend/src/app/workspace/service.ts`、`backend/src/app/task/service.ts`、`backend/src/infra/filestore/workspace.ts`・`task.ts`、`backend/src/rpc/schema.ts`・`views.ts`、`backend/src/main/service.ts`・`rpc.ts`・`views.ts`、`frontend/src/api/client.ts`・`electrobun.ts`、`frontend/src/testing/fakeApi.ts`・`samples.ts`
- Test: 隣の `*.test.ts`、`backend/src/infra/filestore/compat.test.ts`、`backend/src/main/rpc.test.ts`、`frontend/src/api/electrobun.test.ts`

**Interfaces:**
- Produces（domain/workspace。`GroupID` は `task.ID` と同じ UUIDv7）:
  - `class GroupID`、`newGroupID(): GroupID`、`parseGroupID(raw: string): GroupID`、`class GroupTitle`、`newGroupTitle(raw: string): GroupTitle`
  - `type Group = { readonly id: GroupID; readonly title: GroupTitle }`、`Workspace.groups: readonly Group[]`（作った順）
  - `addGroup(w: Workspace, g: Group): Workspace`、`renameGroup(w: Workspace, id: GroupID, title: GroupTitle): Workspace`、`removeGroup(w: Workspace, id: GroupID): Workspace`、`requireGroup(w: Workspace, id: GroupID): Group`
- Produces（domain/task）: `Task.group: workspace.GroupID | undefined`、`Task.moveTo(group: workspace.GroupID | undefined): Task`
- Produces（rpc）:
  - `type GroupView = { id: string; title: string }`、`WorkspaceView.groups: GroupView[]`、`TaskView.groupId: string`（未分類と、無いグループは `""`）、`CreateTaskInput.groupId: string`
  - `createGroup: Request<{ name: string; title: string }, GroupView>`、`renameGroup: Request<{ name: string; groupId: string; title: string }, void>`、`removeGroup: Request<{ name: string; groupId: string }, void>`、`moveTask: Request<{ taskId: string; groupId: string }, void>`（`name` はワークスペースの作ったときの名前）

- [ ] **Step 1: domain の失敗するテストを書く**
  - `newGroupTitle`: 前後の空白を落とす。空、101 文字、制御文字は `ValidationError`（`グループの名前を入力してください`、`グループの名前は 100 文字までです`、`グループの名前に制御文字は使えません`）
  - `addGroup`: `Login` があるときに `login` は `ConflictError("同じ名前のグループがあります: login")`
  - `renameGroup`: 自分の大文字と小文字だけを変えられる。並びは変わらない。無い ID は `NotFoundError`
  - `removeGroup`: ほかの並びが変わらない
- [ ] **Step 2: 落ちることを確かめ、`group.ts` と `Workspace.groups` を実装する** — `workspace.open` は最後の引数に `groups: readonly Group[] = []` を足す。`cd backend && hutch test src/domain/workspace`
- [ ] **Step 3: 保存のテストを書いて実装する** — ワークスペースの行に `groups?: { id, title }[]`、タスクの行に `group?: string`。無ければ書かない。確かめること: 往復で同じになる、グループが無ければ行に項目が出ない、項目の無い前の行が空の一覧と `undefined` で読める。`compat.test.ts` は今のケースを変えずに通す。
- [ ] **Step 4: app のテストを書いて実装する**
  - `workspace.Service`: `createGroup(name, title): Promise<Group>`、`renameGroup(name, id, title): Promise<void>`、`removeGroup(name, id): Promise<void>`。どれも `repo.update` で行う。`removeGroup` はタスクの記録に触らない
  - `task.Service`: `move(id, group | undefined)` は、グループがタスクのワークスペースにあることを確かめてから保存し、`TaskChanged` を発行する。無ければ `NotFoundError` で、保存も発行もしない。`create` は `CreateInput.group` を、worktree を作る前に確かめる
- [ ] **Step 5: 契約と画面のクライアントをつなぐ** — `rpc.test.ts` と `electrobun.test.ts` の表に 4 行ずつ足す。`views.test.ts` に「無いグループを指すタスクの `groupId` は空」を足す。今の `NewTaskDialog` は `groupId: ""` を渡す。`samples.ts` の `home-lab` に、グループ「認証まわり」と、それに入ったタスクを 1 つ足す。
- [ ] **Step 6: 両方のテストと型検査を通してコミットする** — `feat: タスクをまとめるグループを保存できるようにする`

### Task 4: 今やっていることの要約

**Files:**
- Create: `backend/src/domain/timeline/currentwork.ts`、`currentwork.test.ts`
- Modify: `backend/src/app/session/session.ts`・`journal.ts`・`manager.ts`、契約とクライアントのファイル（Task 3 と同じ）、`frontend/src/app/queryKeys.ts`・`useAgentEvents.ts`

**Interfaces:**
- Produces（domain）:
  - `type Progress`（まだ結果の無い道具と、答えを待つ確認。中身は隠す）、`const noProgress: Progress`、`advance(p: Progress, ev: event.Event): Progress`
  - `type CurrentWork = { readonly text: string; readonly detail: string }`、`describe(p: Progress): CurrentWork`
- Produces（app）: `Manager.currentWorks(): ReadonlyMap<string, CurrentWork>`（キーはエージェントの ID。状態が `starting`・`working`・`waiting` のものだけ）
- Produces（rpc）: `type CurrentWorkView = { agentId: string; text: string; detail: string }`、`currentWorks: Request<undefined, CurrentWorkView[]>`、`queryKeys.currentWorks = ["current-works"]`

- [ ] **Step 1: 失敗するテストを書く**（`describe` の `text`）

  | 記録 | `text` | `detail` |
  |---|---|---|
  | 無し | `応答を作成中` | `""` |
  | `Bash` の `tool_use`（`{ command: "bun test auth" }`） | `Bash: bun test auth` | `bun test auth` |
  | `Edit`（`{ file_path: "/w/src/callback.ts" }`） | `Edit: callback.ts` | `/w/src/callback.ts` |
  | 上の 2 つのあと、`Edit` の `tool_result` | `Bash: bun test auth` | `bun test auth` |
  | `permission_request`（`Bash`、`terraform plan`） | `許可待ち: Bash terraform plan` | `terraform plan` |
  | `AskUserQuestion` の `permission_request` | `回答待ち` | `""` |
  | そのあと `permission_resolved` | `応答を作成中` | `""` |
  | 道具の途中で `turn_end` | `応答を作成中` | `""` |
  | `ws_spawn` | `エージェントを作成` | `""` |

  ほかに、対象が複数行なら 1 行目だけ、`text` の対象は 80 文字を超えたら `…` で切る。
- [ ] **Step 2: 落ちることを確かめ、実装する** — 待っている確認を道具より優先し、同じ種類では新しいものを出す。道具の名前は `Tool.label()`。対象は `file_path`・`path`・`notebook_path` ならファイル名、ほかは入力の最初の文字列の値（`domain/remote/timeline.ts` の決まりと同じ）。tsumugi の道具（`mcp__tsumugi__`）は対象を出さない。
- [ ] **Step 3: セッションにつなぐ** — 記録を保存した直後に `advance` を当て、メモリにだけ持つ。プロセスが止まったら `noProgress` に戻す。app のテスト: 道具の記録のあとに `currentWorks()` に出る、止めると消える、待機中のエージェントは出ない。
- [ ] **Step 4: 契約と画面をつなぐ** — 結線の表に 1 行ずつ足す。`useAgentEvents` は `event`・`status`・`activities` で `queryKeys.currentWorks` を無効にする（150ms のまとめは今の仕組みのまま）。`useAgentEvents.test.tsx` に「`event` を 3 つ続けて受けても、取り直しは 1 回」を足す。
- [ ] **Step 5: 全体のテストと型検査を通してコミットする** — `feat: エージェントが今やっていることを 1 行で返す`

### Task 5: 一覧の並べ方と幅の決まり（純粋な関数）

**Files:**
- Create: `frontend/src/features/workspace/taskSections.ts`・`taskSections.test.ts`、`frontend/src/app/layout.ts`・`layout.test.ts`、`frontend/src/features/workspace/useCollapsed.ts`・`useCollapsed.test.tsx`

**Interfaces:**
- Produces:
  - `type GroupSection = { group: GroupView | null; tasks: TaskView[] }`（null は未分類）、`groupSections(w: WorkspaceView): GroupSection[]`
  - `visibleAgents(task: TaskView, selected: boolean): { lead: AgentView | null; open: AgentView[]; closed: AgentView[] }`
  - `type Badge = { kind: "attention"; waiting: number; done: number } | { kind: "working"; count: number } | null`、`collapsedBadge(tasks: TaskView[], doneTaskIds: string[]): Badge`
  - `filterWorkspaces(all: WorkspaceView[], query: string): WorkspaceView[]`
  - `fitLayout(width: number, want: { list: boolean; panel: boolean }): { list: boolean; panel: boolean }`
  - `useCollapsed(): { isCollapsed: (key: string) => boolean; toggle: (key: string) => void; expand: (key: string) => void }`。キーは `ws:<name>`、`group:<id>`、`ungrouped:<name>`。`localStorage` のキーは `tsumugi.collapsed`

- [ ] **Step 1: 失敗するテストを書く**
  - `groupSections`: グループの順に並び、未分類が最後。空のグループも返す。グループがあって未分類のタスクが無ければ、未分類は返さない。グループが無ければ `[{ group: null, tasks }]`。一覧に無い `groupId` のタスクは未分類に入る
  - `visibleAgents`: 選んでいなければ `starting`・`working`・`waiting` だけで `closed` は空。リードは、その 3 つの状態のときだけ返す。選んでいれば待機中と停止中も返す
  - `collapsedBadge`: 対応待ち 1 と作業中 2 → `{ kind: "attention", waiting: 1, done: 0 }`、作業中 2 だけ → `{ kind: "working", count: 2 }`、どれも無ければ null。対応待ちはエージェントの数、完了と作業中はタスクの数
  - `filterWorkspaces`: 大文字と小文字を区別しない部分一致。ワークスペースの名前に当たれば中を全部残し、グループに当たればその中を全部残し、タスクに当たればそのタスクだけを残す。空白だけなら元のまま
  - `fitLayout`: `1154` で両方、`1153` で一覧だけ、`857` で両方なし（両方開く最小は 60+300+480+290+間 24、一覧だけの最小は 60+300+480+間 18 = 858）。閉じたいものは広くても開かない
  - `useCollapsed`: 壊れた保存値では全部開いている。開閉が描き直しのあとも残る
- [ ] **Step 2: 落ちることを確かめ、実装し、通してコミットする** — `cd frontend && bun run test src/features/workspace src/app/layout.test.ts`。`feat: タスクの一覧の並べ方と、幅の決まりを足す`

### Task 6: タスクの一覧とグループの操作

**Files:**
- Create: `frontend/src/features/workspace/TaskList.tsx`（枠、絞り込み、末尾）、`WorkspaceSection.tsx`、`TaskRows.tsx`（タスク、リード、エージェントの行）、`WorkspaceRowMenu.tsx`、`GroupMenu.tsx`、`GroupDialog.tsx`（作成と名前の変更）、`useCurrentWorks.ts`、`frontend/src/ui/Select.tsx`
- Modify: `frontend/src/features/task/TaskMenu.tsx`、`NewTaskDialog.tsx`、`frontend/src/features/workspace/SidebarRow.tsx`（2 段目を足す）、`useWorkspaceActions.ts`、`frontend/src/features/task/useTaskActions.ts`、`frontend/src/features/settings/WorkspacePage.tsx`、`frontend/src/app/useShellDialog.ts`・`ShellDialogs.tsx`
- Test: 隣の `*.test.tsx` と Story（通常、空、絞り込みで 0 件、読み込み失敗は Shell）

**Interfaces:**
- Consumes: Task 3 の RPC、Task 4 の `currentWorks`、Task 5 の関数
- Produces:
  - `TaskList(props: { workspaces: WorkspaceView[]; currentWorkspace: string | null; filterRef: RefObject<HTMLInputElement>; onPickWorkspace: (name: string) => void; onNewTask: (workspace: string, groupId: string) => void; onNewWorkspace: () => void } & 今の Sidebar の、選択・タスク・エージェント・相手の PC・戻すの props)`
  - ダイアログの対象: `{ kind: "newTask"; workspace: string; groupId: string }`、`{ kind: "newGroup"; workspace: string; taskId?: string }`（`taskId` があれば、作ったグループへ移す）、`{ kind: "renameGroup"; workspace: string; groupId: string }`

- [ ] **Step 1: 一覧の失敗するテストを書く**
  - 「2 つのワークスペースのタスクが、切り替えずに両方見える」
  - 「選んでいないタスクでも、作業中のエージェントの行に `Bash: bun test auth` が出る」「リードが許可を待っていると、タスクの下にリードの行が出て、押すとリードの会話を開く」
  - 「ワークスペースの名前を押すと `onPickWorkspace`、矢印を押すとたたむだけ」
  - 「たたんだワークスペースに、対応待ちと完了の件数が出る」
  - 「たたんだワークスペースのタスクを絞り込むと見え、Esc で消すとたたんだ状態に戻る」
  - 今の `Sidebar.test.tsx` と `WorkspaceMenu.test.tsx` のうち、アーカイブ済み、クローズ済み、すべて削除、相手の PC、使用率、版、色のアイコンのテストを移す
- [ ] **Step 2: 落ちることを確かめ、一覧を実装する** — 絞り込みの間は `isCollapsed` を見ずに全部開いて描き、保存値は変えない。ワークスペースの行は、色のアイコン、名前（触れるとディレクトリ）、件数、触れたときに ⌘1〜⌘5 と「＋」（名前は `<ワークスペース> に新しいタスク`）と「…」。`useCurrentWorks` は 1 つのクエリを ID の表にして返し、行ごとに問い合わせない。取れなければ 2 段目を出さない。
- [ ] **Step 3: メニューのテストを書いて実装する** — ワークスペース: 新しいタスク、新しいグループ、名前を変更、方針を編集、ワークスペースの設定、`<名前> を削除`。グループ: 新しいタスク、名前を変更、グループを解除（確かめずに外す。タスクは消えない）。タスク: 今の 3 つに「グループへ移動」を足し、中に、今のグループに印を付けた一覧、未分類、新しいグループ。会話の見出しのメニューも同じ部品なので同じになる。
- [ ] **Step 4: 新しいタスクのダイアログを直す** — 題は「新しいタスク」。タスク名の下に「ワークスペース」と「グループ」の `Select`（グループの最後は「未分類」と「新しいグループ」。後者を選ぶと名前の欄が出て、作成を押したときに `createGroup` → `createTask` の順に呼ぶ）。テスト: 「ワークスペースを変えると、グループは未分類に戻る」「グループの作成に成功しタスクの作成に失敗したら、やり直しで同じグループを二重に作らない」。
- [ ] **Step 5: 設定のワークスペースに「グループ」の欄を足す** — 一覧、追加、名前の変更、解除。
- [ ] **Step 6: テストと Story を通してコミットする** — `feat: 全ワークスペースのタスクを、グループごとに 1 つの一覧で出す`

### Task 7: 機能の列とシェル

**Files:**
- Create: `frontend/src/app/Rail.tsx`、`frontend/src/features/workspace/WaitingList.tsx`、`frontend/src/app/useLayout.ts`（窓の幅と利用者の選択を `fitLayout` に渡す）
- Modify: `frontend/src/app/Shell.tsx`、`useShortcuts.ts`、`useViewing.ts`、`WorkspaceSwitcher.tsx`（切り替えだけのメニュー）、`frontend/src/features/conversation/ConversationHeader.tsx`
- Test: `Rail.test.tsx`、`WaitingList.test.tsx`、`Shell.test.tsx`、`ShellRemote.test.tsx`

**Interfaces:**
- Consumes: `TaskList`、`SettingsDialog`、`fitLayout`
- Produces: `type RailView = "tasks" | "waiting"`、`type RailItem = { view: RailView; label: string; icon: LucideIcon; badge?: number }`、`Rail(props: { items: RailItem[]; current: RailView; onSelect: (v: RailView) => void; onSettings: () => void; remote?: { connected: number; onOpen: () => void } })`。「設定」は `RailView` に入れず、`onSettings` で Task 2 のポップアップを開くだけにする

- [ ] **Step 1: 失敗するテストを書く**
  - 「対応待ちを押すと一覧が対応待ちに替わり、会話は替わらない。行を押すと会話が替わり、入力欄にフォーカスが移る」
  - 「一覧を閉じて対応待ちを押すと、一覧が開く」
  - 「『設定』を押すと設定のポップアップが開き、一覧は替わらない。閉じると『設定』のボタンへフォーカスが戻る」
  - 「⌘O で一覧が開き、絞り込みにフォーカスが移る」「⌘2 で 2 番目のワークスペースの、最後に見ていたエージェントの会話が開き、たたんであれば開く」「設定の間は ⌘2 が効かない」
  - 「空のワークスペースの名前を押すと空の画面が出て、上端の新しいタスクはそのワークスペースを選んだ状態で開く」「ワークスペースを作ると、そこへ移る」
  - 「一覧を閉じると、会話の見出しに、開閉、新しいタスク、ワークスペースのアイコンが出て、アイコンから切り替えられる」
  - 「幅 1100px では右のパネルが隠れ、開閉のボタンを押すと重ねて出て、外を押すと閉じる。幅を戻すと元の選択に戻る」
  - 「リモート接続がオフなら『リモート』を出さない。1 台つながっていれば読み上げの名前が『リモート接続 接続中』になる」
- [ ] **Step 2: 落ちることを確かめ、実装する** — 一覧は外さずに `hidden` で隠す。重ねて出すものは `layers.ts` の決まりに合わせ、ダイアログの後ろに置く。窓をつかむ場所は、一覧の上端、見出し、右のパネルの上端の空き。信号ボタンの余白は、今の `lead` の条件（全画面と Windows で詰める）を、機能の列の上端と、一覧を閉じたときの見出しに使う。空の画面の文の「左上の鉛筆のボタン」を「一覧の上のボタン」に直す。
- [ ] **Step 3: テスト、`web-lint`、`bunx tsc`、Storybook のビルドを通してコミットする** — `feat: 左端の列で機能を切り替える画面にする`

### Task 8: 使わなくなったものの片付けと E2E

**Files:**
- Delete: `frontend/src/features/workspace/Sidebar.tsx`、`WorkspaceMenu.tsx`、`WaitingMenu.tsx` と、そのテスト・Story（移し終えたことを、消す前に 1 件ずつ突き合わせる）
- Modify: `e2e/scenarios/steps.ts`、`close.spec.ts`

- [ ] **Step 1: 消すテストの `test(...)` の名前を全部書き出し、移した先か、要らなくなった理由を PR の本文の表にする。** 移し先の無い行があれば、先にテストを足す。
- [ ] **Step 2: ファイルを消し、参照が残らないことを確かめる** — `grep -rn "WaitingMenu\|WorkspaceMenu\|workspace/Sidebar" frontend/src` が 0 件。
- [ ] **Step 3: E2E を直す** — `dialog("work に新しいタスク")` を `dialog("新しいタスク")` にし、上端のボタンと行のボタン（`work に新しいタスク`）を取り違えないよう、完全一致で引く。シナリオの数と確かめる中身は減らさない。
- [ ] **Step 4: `mise run e2e` を流す** — 全シナリオが通る。手元で流せなければ CI の結果で確かめ、そのことを PR に書く。
- [ ] **Step 5: コミットする** — `refactor: 前のサイドバーを消し、E2E を新しい画面に合わせる`

### Task 9: 対応表の全行の確かめと文書

**Files:**
- Modify: `docs/design.md`（6.7 節と、3 節の用語に「グループ」）、`.claude/rules/web-ui.md`（「新しいタスク」のボタンの決まり、ショートカットの例外）、対応表で見つかった直し

- [ ] **Step 1: 開発モードのアプリを起動し、設計書 5 節の対応表を上から 1 行ずつ操作する** — 行ごとに「操作」「見えた結果」「OK か NG」を書く。許可確認、質問、相手の PC は、実際に出して確かめる。自分で操作できない行は「未確認」と書き、OK にしない。
- [ ] **Step 2: NG を直し、その行をやり直す。**
- [ ] **Step 3: 未確認の行だけを、リードが利用者に頼む**（一度に 1 つ、操作と期待する結果を添えて）。
- [ ] **Step 4: 文書を直す** — 6.7 節は今の形だけを書き、経緯は設計書へのリンクにする。
- [ ] **Step 5: 表を PR の本文に載せてコミットする** — `docs: 新しい画面の骨格を設計書と決まりに反映する`。Windows の実機で確かめていない行は、そう書く。
