# 画面の作り直し 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 画面を Arc 風(ワークスペースのアイコン切り替え、タスク中心のサイドバー、会話のカード、右の「いま」)に作り直し、ワークスペースを閉じられるようにする。

**Architecture:** Go には「ワークスペースを閉じる」だけを足す(domain の判定、app の `workspace.Service.Close`、infra のディレクトリ削除と記録の削除、desktop の `CloseWorkspace`)。画面は、`Shell` の骨組み、サイドバー、切り替えの一覧、「いま」の欄、閉じるシートを作り直す。会話の中身(`ConversationPane` の時系列と入力欄)はそのまま使う。

**Tech Stack:** Go 1.x / Wails v3.1.0、React + TypeScript + Vite、TanStack Query、Tailwind CSS v4、Radix UI、vitest + Testing Library、Storybook。

**Spec:** `docs/superpowers/specs/2026-12-22-ui-redesign-design.md`(実装者は必ず読む。モック: https://claude.ai/artifact/WxLTCJmkW3vEFUnpxVchqt)

## Global Constraints

- 今ある機能を 1 つも減らさない(設計書 5 節の一覧)。
- 会話はチャット形式のまま(吹き出し、左右、名前、Markdown、作業のたたみ)。`ConversationPane` の中身は変えない。
- サイドバーは幅 250px。「いま」の欄は幅 290px。会話の見出しの帯は高さ 46px。カードの角丸は 10px、カード間は 8px。
- ワークスペースのアイコンは最大 5 個。返事待ちのあるものは必ず並べる。6 個以上で「…」。⌘O で切り替えの一覧、⌘1〜⌘5 でアイコンへ。
- 返事待ちの件数には、オーケストレーター自身の返事待ちも数える。
- 層の依存は `desktop → app ← infra`。`internal/desktop` を変えたら `mise run gen` を流し、`frontend/bindings/` もコミットする。
- エラーは `domain.ErrValidation` / `ErrNotFound` / `ErrConflict` だけを使う。新しい `code` は作らない。
- 色は `theme/index.css` のトークンだけを使い、色コードを直書きしない。文字と地のコントラストは 4.5:1 以上。
- Radix は `ui/` の中でだけ import する。画面と部品には Story(通常、空、読み込み失敗)を置く。
- ghq の本体は消さない。シンボリックリンクはリンクだけを消し、行き先をたどらない。
- コメントと文言は日本語。コミットの末尾に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` を付ける。

## Review Focus

- タスクが 0 件のワークスペースを閉じる: シートは「閉じられる」とだけ出し、すぐに「ワークスペースを閉じる」を押せる(Task 8 のテスト)。
- 選んでいるワークスペースを閉じる: 最近使った順の次のワークスペースを選ぶ。最後の 1 つなら「ワークスペースを作る」の空の表示になる(Task 6 のテスト)。
- `localStorage` の最近使った順が壊れている、または消えたワークスペースの名前を含む: 無視して、ツリーの順で並べる(Task 4 のテスト)。
- 「いま」の欄で、会話の中から先に答えた許可を押した: `not_found` の通知を出し、取り直しで枚から許可が消える(Task 7 のテスト)。
- ターミナルで操作中のエージェントがいるタスク: 閉じるシートでは「止まる」に数え、「閉じられる N 件」にも数えない(Task 8 のテスト)。

---

## ファイル構成

| ファイル | 役割 |
|---|---|
| `internal/domain/task/close.go`(新規) | `RequireNoTasksIn`: ワークスペースにタスクが残っていれば `ErrConflict` |
| `internal/app/workspace/service.go`・`repository.go` | `Close`、`Repository.Delete`、`Dirs.RemoveIfOnlyLinks`、`TaskLister` |
| `internal/app/workspace/workspacetest/fake.go` | フェイクに `Delete`・`RemoveIfOnlyLinks`・`TaskLister` |
| `internal/infra/filestore/workspace.go` | `WorkspaceRepository.Delete` |
| `internal/infra/workspacedir/workspacedir.go` | `Dirs.RemoveIfOnlyLinks` |
| `internal/desktop/service.go`・`views.go` | `CloseWorkspace`、`WorkspaceClosedView` |
| `main.go` | 配線、`InvisibleTitleBarHeight` を 46 に |
| `frontend/src/api/client.ts`・`testing/fakeApi.ts`・`testing/samples.ts` | `closeWorkspace`、サンプルの追加 |
| `frontend/src/theme/index.css` | トークンの置き換え、ワークスペースの 6 色 |
| `frontend/src/ui/WorkspaceIcon.tsx`・`Sheet.tsx`(新規) | 部品と Story |
| `frontend/src/features/workspace/workspaceOrder.ts`・`useRecentWorkspaces.ts`(新規) | 色、返事待ちの件数、並べる順、最近使った順の保存 |
| `frontend/src/features/workspace/Sidebar.tsx`(新規、`WorkspaceTree.tsx` を置き換え) | サイドバー |
| `frontend/src/features/workspace/WorkspaceSwitcher.tsx`(新規) | 切り替えの一覧 |
| `frontend/src/features/workspace/closeWorkspace.ts`・`CloseWorkspaceSheet.tsx`(新規) | 閉じるシート |
| `frontend/src/features/conversation/agentNow.ts`・`NowPanel.tsx`(新規) | 「いま」の欄 |
| `frontend/src/app/Shell.tsx`(作り直し)、`TitleBar.tsx`(削除) | 骨組み、選択、ショートカット |
| `.claude/rules/web-ui.md`・`web-architecture.md`・`desktop-api.md`、`docs/design.md` | 規則と設計書の書き直し |

---

### Task 1: Go の「ワークスペースを閉じる」(domain・app・infra)

**Files:**
- Create: `internal/domain/task/close.go`、`internal/domain/task/close_test.go`
- Modify: `internal/app/workspace/repository.go`、`service.go`、`service_test.go`、`workspacetest/fake.go`
- Modify: `internal/infra/filestore/workspace.go`、`workspace_test.go`(なければ作る)
- Modify: `internal/infra/workspacedir/workspacedir.go`、`workspacedir_test.go`

**Interfaces:**
- Produces:
  - `func RequireNoTasksIn(ws workspace.Name, ts []Task) error`(`domain/task`)。`ws` に属するタスクがあれば、`fmt.Errorf("%w: タスクが残っています: %s", domain.ErrConflict, 名前をカンマで並べたもの)`。なければ nil。
  - `workspace.Repository` に `Delete(ctx context.Context, name workspace.Name) error` を足す。無ければ `ErrNotFound`。
  - `workspace.Dirs` に `RemoveIfOnlyLinks(ctx context.Context, dir fspath.Abs) (bool, error)` を足す。
  - `type TaskLister interface { List(ctx context.Context) ([]task.Task, error) }`(`app/workspace`)。
  - `func NewService(r Repository, d Dirs, g Ghq, ts TaskLister) *Service`(引数を 1 つ足す)。
  - `func (s *Service) Close(ctx context.Context, name workspace.Name, removeDir bool) (dirKept bool, err error)`。
  - `func (s *Service) Find(ctx context.Context, name workspace.Name) (workspace.Workspace, error)`(`repo.Find` を返すだけ。Task 2 が使う)。

- [ ] **Step 1: domain の失敗するテストを書く**(`close_test.go`)
  - `TestRequireNoTasksInConflict`: `home-lab` のタスク `a`・`b` と `other` のタスク `c` を渡すと、`errors.Is(err, domain.ErrConflict)` で、文に `a` と `b` を含み `c` を含まない。
  - `TestRequireNoTasksInEmpty`: `home-lab` のタスクが無ければ nil(ほかのワークスペースのタスクはあってよい)。
- [ ] **Step 2: 失敗を確かめる** — `go test ./internal/domain/task/ -run RequireNoTasksIn` が未定義で FAIL。
- [ ] **Step 3: `RequireNoTasksIn` を実装する。**
- [ ] **Step 4: app の失敗するテストを書く**(`service_test.go`。フェイクの `TaskLister` は `workspacetest.Tasks{Items []task.Task}`)
  - `TestCloseRemovesRecordAndDir`: タスクなし、`removeDir=true`、`RemoveIfOnlyLinks` が true → `dirKept=false`。記録が消え、`Dirs.RemovedDirs` に `w.Dir` が入る。
  - `TestCloseKeepsDirWithOtherFiles`: `RemoveIfOnlyLinks` が false → `dirKept=true`。記録は消える。
  - `TestCloseWithoutRemovingDir`: `removeDir=false` → `RemoveIfOnlyLinks` を呼ばない。`dirKept=false`。記録は消える。
  - `TestCloseRefusesWhenTasksRemain`: タスクが残る → `ErrConflict`。記録もディレクトリも残る。
  - `TestCloseUnknownWorkspace`: 無い名前 → `ErrNotFound`。
- [ ] **Step 5: `Close` を実装する。** 順は `Find` → `List` → `RequireNoTasksIn` →(`removeDir` なら `RemoveIfOnlyLinks`)→ `Delete`。ディレクトリの削除が失敗したら記録を消さずにエラーを返す(閉じ直せるように)。フェイクと `main.go` の `NewService` の呼び出し(`store.Tasks()` を渡す)も直す。
- [ ] **Step 6: infra の失敗するテストを書く**
  - `filestore`: `TestWorkspaceDelete`(保存した 2 つのうち 1 つを消すと、`List` に残りだけが出る)、`TestWorkspaceDeleteMissing`(`ErrNotFound`)。
  - `workspacedir`: `TestRemoveIfOnlyLinks`(`t.TempDir()` に、別のディレクトリへのシンボリックリンク 2 つと空の `tasks/` → true。ディレクトリが消え、リンクの行き先は残る)、`TestRemoveIfOnlyLinksKeepsOtherFiles`(ふつうのファイル `notes.md` がある → false で何も消さない)、`TestRemoveIfOnlyLinksKeepsNonEmptyTasks`(`tasks/x/` がある → false)、`TestRemoveIfOnlyLinksMissing`(ディレクトリが無い → true、エラーなし)。
- [ ] **Step 7: `Delete` と `RemoveIfOnlyLinks` を実装する。** `RemoveIfOnlyLinks` は `os.Lstat` で種類を見る。先に全部を調べてから、リンクと `tasks/` と本体を `os.Remove` で消す(`RemoveAll` は使わない)。
- [ ] **Step 8: 通るのを確かめる** — `mise run test` と `mise run lint` が PASS。
- [ ] **Step 9: コミット** — `feat: ワークスペースを閉じる処理を Go に足す`

### Task 2: `CloseWorkspace` を画面から呼べるようにする

**Files:**
- Modify: `internal/desktop/service.go`、`views.go`、`service_test.go`
- Modify: `frontend/bindings/`(`mise run gen` で作り直す)
- Modify: `frontend/src/api/client.ts`、`client.test.ts`、`frontend/src/testing/fakeApi.ts`

**Interfaces:**
- Consumes: Task 1 の `Service.Close`。
- Produces:
  - `type WorkspaceClosedView struct { DirKept bool \`json:"dirKept"\`; Dir string \`json:"dir"\` }`。`Dir` は消さなかったときだけ、そのパス。消したら空。
  - `func (s *Service) CloseWorkspace(name string, removeDir bool) (WorkspaceClosedView, error)`
  - TS: `Api.closeWorkspace(name: string, removeDir: boolean): Promise<WorkspaceClosedView>`、`export type WorkspaceClosedView = Gen.WorkspaceClosedView`。`fakeApi` の既定は `{ dirKept: false, dir: "" }`。

- [ ] **Step 1: 失敗するテストを書く** — `TestServiceCloseWorkspace`(タスクのないワークスペースを閉じると `Tree` から消える。`DirKept` が false)、`TestServiceCloseWorkspaceRejectsInvalidName`(`""` → `ErrValidation`)。
- [ ] **Step 2: 失敗を確かめる** — `go test ./internal/desktop/ -run CloseWorkspace` が FAIL。
- [ ] **Step 3: 実装する。** 名前を `workspace.NewName` で値にし、Task 1 の `Service.Find` で `Dir` を引いてから `Close` を呼ぶ。`dirKept` が真なら `Dir` に `w.Dir.String()` を入れる。
- [ ] **Step 4: `mise run gen` を流し、`client.ts` に `closeWorkspace` を足す。** `client.test.ts` に、生成された関数へ引数がそのまま渡ることのテストを、既存の `closeTask` のテストにならって足す。
- [ ] **Step 5: 通るのを確かめる** — `mise run test`、`mise run web-test` が PASS。
- [ ] **Step 6: コミット** — `feat: 画面から CloseWorkspace を呼べるようにする`(`frontend/bindings/` を含める)

### Task 3: トークンと部品(WorkspaceIcon・Sheet)

**Files:**
- Modify: `frontend/src/theme/index.css`、`theme/Tokens.stories.tsx`
- Create: `frontend/src/ui/WorkspaceIcon.tsx`・`.stories.tsx`、`frontend/src/ui/Sheet.tsx`・`.stories.tsx`
- Test: `frontend/src/ui/basic.test.tsx`

**Interfaces:**
- Produces:
  - トークン: `--color-ground: #1d2433`(窓の地)、`--color-surface: #1c1c1e`(カード)、`--color-surface-2: #232326`、`--color-surface-3: #2a2a2e`(浮くもの)、`--color-line: #2c2c30`、`--color-accent: #0a84ff`、`--color-on-accent: #ffffff`、`--color-ws-0`〜`--color-ws-5`(`#2d5bd7`・`#1f8a5b`・`#8a4b1f`・`#7a3fd1`・`#b0306a`・`#2a7f8f`。白い頭文字と 4.5:1 を確かめて調整してよい)、`--radius-pane: 10px`。ほかの既存のトークン名(`ink`・`ink-sub`・`working`・`waiting`・`idle`・`orchestrator`・`agent`・`danger` など)は残し、値はコントラストを満たすように選び直す(設計書 7 節でビルダー任せ)。
  - `WorkspaceIcon({ name, colorIndex, selected, waiting, onClick }: { name: string; colorIndex: number; selected: boolean; waiting: boolean; onClick: () => void })`: 30px の角丸四角の `<button>`。中身は名前の頭文字(大文字)。`aria-label` は返事待ちなら `${name}(返事待ちあり)`、そうでなければ `name`。`aria-pressed={selected}`。
  - `Sheet({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode })`: Radix Dialog を窓の上端に付けて出す(幅 700px、上の角丸なし)。`title` は見出しに使う。

- [ ] **Step 1: 失敗するテストを書く**(`basic.test.tsx`)— `WorkspaceIcon` が頭文字 `H` を出し、`waiting` で読み上げの名前が `home-lab(返事待ちあり)` になる。押すと `onClick` が呼ばれる。`Sheet` を開くと、`title` の名前の dialog が出て、Escape で `onOpenChange(false)` が呼ばれる。
- [ ] **Step 2: 失敗を確かめる** — `cd frontend && npx vitest run src/ui/basic.test.tsx` が FAIL。
- [ ] **Step 3: トークンと 2 つの部品を実装し、Story を置く**(WorkspaceIcon は 6 色 × 選択あり・なし × 返事待ちあり・なし、Sheet は開いた状態)。
- [ ] **Step 4: 通るのを確かめる** — `mise run web-test`、`mise run web-lint` が PASS。Storybook の a11y に違反がない。
- [ ] **Step 5: コミット** — `feat: Arc 風のトークンと、ワークスペースのアイコンとシートの部品を足す`

### Task 4: 並べる順と返事待ちの件数(純粋な関数と保存)

**Files:**
- Create: `frontend/src/features/workspace/workspaceOrder.ts`・`.test.ts`、`useRecentWorkspaces.ts`・`.test.tsx`

**Interfaces:**
- Produces:
  - `workspaceColor(name: string): number`: 0〜5。文字コードの和を 6 で割った余り。
  - `waitingCount(task: TaskView): number`: `status === "waiting"` のメンバーの数(オーケストレーターを含む)。
  - `workspaceWaiting(ws: WorkspaceView): number`: タスクの `waitingCount` の和。
  - `orderWorkspaces(all: WorkspaceView[], recent: string[]): WorkspaceView[]`: `recent` にある順、残りはツリーの順。`recent` の中の知らない名前は無視する。
  - `visibleWorkspaces(all: WorkspaceView[], recent: string[], limit = 5): { shown: WorkspaceView[]; overflow: boolean }`
  - `useRecentWorkspaces(): { recent: string[]; touch: (name: string) => void; forget: (name: string) => void }`: `localStorage` のキー `tsumugi.recentWorkspaces`(文字列の配列の JSON)。読めない・配列でないときは `[]`。`touch` は先頭に移す。

`visibleWorkspaces` の決め方(テストで決まらない部分):

```
ordered = orderWorkspaces(all, recent)
waiting = ordered のうち workspaceWaiting > 0 のもの(先頭から limit 個まで)
rest    = ordered のうち waiting に入らなかったものを先頭から (limit - waiting の数) 個
shown   = ordered の順を保ったまま、waiting ∪ rest に入るものだけ
overflow = all.length > limit
```

- [ ] **Step 1: 失敗するテストを書く**
  - `waitingCount`: `sampleTeamTask` の br-cluster(waiting)とオーケストレーターを waiting にしたもの → 2。
  - `orderWorkspaces`: `recent = ["task-mgmt", "gone"]` → `task-mgmt` が先、`home-lab` が後。`gone` は無視する。
  - `visibleWorkspaces`: 7 個で返事待ちなし → 最近の 5 個、`overflow: true`。7 個で、最近の順で 7 番目が返事待ち → それが入り、5 番目が外れる。並びは `ordered` の順。4 個 → 全部、`overflow: false`。
  - `useRecentWorkspaces`: `localStorage` に `"{"` が入っている → `recent` は `[]`。`touch("a")`、`touch("b")`、`touch("a")` → `["a", "b"]`。`forget("a")` → `["b"]`。
- [ ] **Step 2: 失敗を確かめる** — `npx vitest run src/features/workspace/workspaceOrder.test.ts` が FAIL。
- [ ] **Step 3: 実装する。**
- [ ] **Step 4: 通るのを確かめる** — `mise run web-test` が PASS。
- [ ] **Step 5: コミット** — `feat: ワークスペースの並べる順と返事待ちの数え方を足す`

### Task 5: サイドバーと切り替えの一覧

**Files:**
- Create: `frontend/src/features/workspace/Sidebar.tsx`・`.test.tsx`・`.stories.tsx`、`WorkspaceSwitcher.tsx`・`.test.tsx`・`.stories.tsx`
- Delete: `frontend/src/features/workspace/WorkspaceTree.tsx`・`.test.tsx`・`.stories.tsx`(`Shell` からの参照は Task 6 で外すので、この Task では消さずに残し、Task 6 で消す)
- Modify: `frontend/src/testing/samples.ts`(ワークスペースが 7 つある `sampleManyWorkspaces` を足す)

**Interfaces:**
- Consumes: Task 3 の `WorkspaceIcon`、Task 4 の `visibleWorkspaces`・`waitingCount`・`workspaceWaiting`・`workspaceColor`。
- Produces:
  - `Sidebar(props: { workspaces: WorkspaceView[]; recent: string[]; selectedWorkspace: string | null; selectedTaskId: string | null; selectedAgentId: string | null; onSelectWorkspace: (name: string) => void; onSelect: (task: TaskView, agent: AgentView | null) => void; onNewTask: () => void; onNewWorkspace: () => void; onOpenSwitcher: () => void; onCloseWorkspace: (name: string) => void; onSettings: () => void })`。データは受け取るだけで、取得は `Shell` が行う。
  - `WorkspaceSwitcher(props: { open: boolean; onOpenChange: (open: boolean) => void; workspaces: WorkspaceView[]; recent: string[]; onPick: (name: string) => void; onNewWorkspace: () => void; onCloseWorkspace: (name: string) => void })`。

サイドバーの決まり(設計書 6.2):
- 上から、信号ボタンの場所(高さ 38px の空き。`--wails-draggable: drag`)、ワークスペース名と「閉じる…」ボタン(`aria-label` は `${name} を閉じる`)、タスク、「＋ 新しいタスク」、下の帯(アイコン、「…」は overflow のときだけ、「＋」、「設定」)。
- オーケストレーターのいるタスク: タスクの行の読み上げの名前は `${task.name}`(返事待ちがあれば `${task.name} 返事待ち ${n}`)。押すと `onSelect(task, オーケストレーター)`。選んでいるタスクだけ、エージェントの行(`${name} ${状態の文言}`)を並べる。オーケストレーターの行は作らない。
- ソロのタスク: 1 行(`${task.name} ソロ`、状態の点付き)。押すと `onSelect(task, task.agents[0])`。
- ワークスペースのタスクが 0 件なら「タスクはまだありません」。ワークスペースが 0 件なら空の表示(「ワークスペースを作る」ボタン)。

- [ ] **Step 1: 失敗するテストを書く**(`Sidebar.test.tsx`)
  - `unify-callback` を選んでいると、その塊のボタンは `["unify-callback 返事待ち 1", "br-cluster 返事待ち", "zitadel-tf 待機中"]` で、「オーケストレーター」の行が無い。
  - 選んでいない `unify-callback` のエージェントの行は出ない。
  - オーケストレーターを waiting にしたサンプルでは、タスクの行が `返事待ち 2`。
  - ソロのタスクを押すと `onSelect(sampleTask, sampleTask.agents[0])`。
  - `sampleManyWorkspaces` ではアイコンが 5 個と「…」。「…」で `onOpenSwitcher`。
  - 「home-lab を閉じる」で `onCloseWorkspace("home-lab")`。
- [ ] **Step 2: 失敗するテストを書く**(`WorkspaceSwitcher.test.tsx`)— 「絞り込む」の欄に `task` と打つと `task-mgmt` だけ残る。各行にタスク数と返事待ちの件数が出る。行を押すと `onPick` と `onOpenChange(false)`。行の「閉じる…」で `onCloseWorkspace`。
- [ ] **Step 3: 失敗を確かめる** — `npx vitest run src/features/workspace/` が FAIL。
- [ ] **Step 4: 2 つの画面を実装し、Story を置く**(通常、ワークスペース 7 つ、タスク 0 件、ワークスペース 0 件)。`WorkspaceSwitcher` は `ui/Dialog` を使う。
- [ ] **Step 5: 通るのを確かめる** — `mise run web-test`、`mise run web-lint` が PASS。
- [ ] **Step 6: コミット** — `feat: Arc 風のサイドバーとワークスペースの切り替えの一覧を足す`

### Task 6: Shell の骨組みを作り直す

**Files:**
- Modify: `frontend/src/app/Shell.tsx`・`Shell.test.tsx`・`Shell.stories.tsx`、`frontend/src/features/conversation/ConversationPane.tsx`(見出しの帯の高さと、サイドバーを隠すボタン)
- Delete: `frontend/src/app/TitleBar.tsx`・`TitleBar.stories.tsx`、`features/workspace/WorkspaceTree.*`
- Modify: `main.go`(`InvisibleTitleBarHeight: 46`、コメントを会話の見出しの帯に合わせる)

**Interfaces:**
- Consumes: Task 4 の `useRecentWorkspaces`・`orderWorkspaces`・`visibleWorkspaces`、Task 5 の `Sidebar`・`WorkspaceSwitcher`。
- Produces: `Shell` の state は `{ workspace: string | null; taskId: string | null; agentId: string | null }`、ダイアログは `"task" | "workspace" | "settings" | "switcher" | null`、閉じるシートは `closingWorkspace: string | null`(シート本体は Task 8 で差し込む。この Task では state と入口だけを作る)。

決まり:
- 骨組みは `div.flex h-full bg-ground p-2 pl-0 gap-2` に、サイドバー、会話のカード(`bg-surface rounded-pane`)、「いま」の欄の置き場所(Task 7 で中身を入れる。タスクを選んでいるときだけ)。
- 会話の見出しの帯(高さ 46px)に `--wails-draggable: drag` を付け、ボタンには `no-drag` を付ける。いちばん左に「サイドバーを隠す / サイドバーを表示」のボタン(`aria-pressed`)。⌘⇧S でも切り替える。
- 起動時の警告の帯(`WarningBanner`)は会話のカードの上端に置く。タスクを選んでいないときは、カードの中に今の空の表示(「タスクかエージェントを選んでください」)を出す。
- 最初に選ぶワークスペースは `orderWorkspaces(...)[0]`。ワークスペースを選んだら `touch`。
- ⌘O で切り替えの一覧を開く。⌘1〜⌘5 で `visibleWorkspaces(...).shown[i]` を選ぶ(入力欄にフォーカスがあっても効く。`Meta` を伴うときだけ反応する)。
- 選んでいたワークスペースが一覧から消えたら(閉じた)、`forget` してから `orderWorkspaces(...)[0]` を選ぶ。1 つもなければ、会話のカードに空の表示「ワークスペースがありません」と「ワークスペースを作る」ボタン。

- [ ] **Step 1: 失敗するテストに書き直す**(`Shell.test.tsx`)
  - 起動するとサイドバーに `home-lab` が出て、そのタスクが並ぶ。`task-mgmt` のアイコンを押すと `feat/login` が並ぶ。
  - `zitadel-tf` のソロのタスクを押すと、見出しが `あなた ⇄ zitadel-tf` になり、会話が出る(今のテストを移す)。
  - 「サイドバーを隠す」を押すとサイドバーが消え、もう一度押すと戻る。
  - ⌘O で切り替えの一覧(dialog「ワークスペースを切り替え」)が開く。⌘2 で 2 番目のワークスペースを選ぶ。
  - `tree` が 2 回目に `home-lab` を含まない値を返すようにしたうえで `home-lab` を選び、取り直させると `task-mgmt` が選ばれる。`tree` が `[]` を返すと「ワークスペースがありません」。
  - 設定を開いて Escape で閉じると、フォーカスが「設定」に戻る(今のテストを残す)。
- [ ] **Step 2: 失敗を確かめる** — `npx vitest run src/app/Shell.test.tsx` が FAIL。
- [ ] **Step 3: 実装する。** `TitleBar` と `WorkspaceTree` を消し、Story を書き直す。
- [ ] **Step 4: 通るのを確かめる** — `mise run web-test`、`mise run web-lint`、`mise run test` が PASS。
- [ ] **Step 5: 実機で確かめる** — `mise run dev` で、窓を見出しの帯とサイドバーの上端でつかんで動かせる。全画面で上に寄せても、信号ボタンがサイドバーの左上に収まり、ボタンと重ならない。
- [ ] **Step 6: コミット** — `feat: 画面の骨組みを Arc 風に作り直す`

### Task 7: 「いま」の欄

**Files:**
- Create: `frontend/src/features/conversation/agentNow.ts`・`.test.ts`、`NowPanel.tsx`・`.test.tsx`・`.stories.tsx`
- Modify: `frontend/src/app/Shell.tsx`(欄を差し込む)、`frontend/src/testing/samples.ts`(終わっていない作業を持つ時系列 `sampleRunningTimeline` を足す)

**Interfaces:**
- Consumes: `useTimeline(agentId)`(既存)、`statusLabel`・`agentLabel`(既存)、`api.respondPermission`。
- Produces:
  - `type AgentNow = { running: string | null; permission: { requestId: string; toolName: string; input: string } | null; question: string | null }`
  - `agentNow(items: ItemView[]): AgentNow`
  - `NowPanel(props: { task: TaskView; currentAgentId: string; onOpen: (agent: AgentView) => void })`

`agentNow` の決まり:
- `permission`: 最後の `kind === "permission"` で `permission === "pending"` の項目。
- `question`: 最後の `kind === "question"` で `permission === "pending"` の項目の、最初の質問の `text`。
- `running`: 最後の項目が `kind === "work"` なら、その `tools` の中で最後の `done === false` の行の `label`。なければ null。

欄の決まり(設計書 6.5):
- 見出し「いま」。「エージェント」の下に、オーケストレーター以外のメンバーを 1 枚ずつ。`status === "waiting"` を先に、残りはツリーの順。
- `currentAgentId` がオーケストレーターでなく、オーケストレーターが waiting なら、「指揮」の枚をいちばん上に足す。
- 枚の名前のボタン(`${名前} ${状態の文言}`)で `onOpen(agent)`。作業中なら `${running} を実行中…`。許可待ちなら `${toolName}` と入力の頭 60 字、「許可」「拒否」「会話へ」。質問待ちなら質問の頭 60 字と「会話へ」。
- 「許可」「拒否」は `respondPermission(agent.id, requestId, allow)`。成功で `["timeline", agent.id]` と `["tree"]` を無効化する。失敗は `showNotice(errorMessage(e))` のあとで、同じキーを無効化する。
- 「成果」「PR」の見出しの下に「まだありません」。

- [ ] **Step 1: 失敗するテストを書く**(`agentNow.test.ts`)— 待っている許可 → `permission` に `requestId` と `toolName`。答え済み(`allow`)の許可だけ → null。最後が終わっていない作業 → `running` が `label`。最後がメッセージ → `running` が null。待っている質問 → `question` が最初の質問の文。
- [ ] **Step 2: 失敗するテストを書く**(`NowPanel.test.tsx`)
  - `sampleTeamTask` で、オーケストレーターの会話を見ているとき、枚は `br-cluster`(返事待ち、先頭)と `zitadel-tf` だけで、「指揮」の枚が無い。
  - br-cluster の枚の「許可」で `respondPermission(sampleTeamAgent.id, <その requestId>, true)` が呼ばれる。
  - `respondPermission` が `new ApiError("not_found", "見つかりません")` で失敗すると、通知に「見つかりません」が出る。
  - br-cluster の会話を見ていて、オーケストレーターが waiting なら、先頭に「指揮」の枚がある。
  - 「成果」と「PR」の下に「まだありません」。
- [ ] **Step 3: 失敗を確かめる** — `npx vitest run src/features/conversation/agentNow.test.ts src/features/conversation/NowPanel.test.tsx` が FAIL。
- [ ] **Step 4: 実装し、Shell に差し込み、Story を置く**(通常、許可待ちあり、作業中、時系列の読み込み失敗)。
- [ ] **Step 5: 通るのを確かめる** — `mise run web-test`、`mise run web-lint` が PASS。
- [ ] **Step 6: コミット** — `feat: 会話の右に「いま」の欄を足す`

### Task 8: ワークスペースを閉じるシート

**Files:**
- Create: `frontend/src/features/workspace/closeWorkspace.ts`・`.test.ts`、`CloseWorkspaceSheet.tsx`・`.test.tsx`・`.stories.tsx`
- Modify: `frontend/src/app/Shell.tsx`(シートを差し込む)

**Interfaces:**
- Consumes: Task 2 の `api.closeWorkspace`、既存の `api.checkClose`・`api.closeTask`、Task 3 の `Sheet`。
- Produces:
  - `type CloseRow = { task: TaskView; reasons: string[]; closable: boolean }`
  - `closeRows(tasks: TaskView[], blockers: Record<string, BlockerView[] | undefined>): CloseRow[]`
  - `CloseWorkspaceSheet(props: { workspace: WorkspaceView | null; onOpenChange: (open: boolean) => void; onOpenTask: (task: TaskView) => void; onClosed: (name: string) => void })`

`closeRows` の理由の文(この順):
- 各 blocker: 未コミットがあれば `${agent}: 未コミットの変更 ${n} ファイル`、未 push があれば `${agent}: 未 push のコミット ${n}`。
- `status === "terminal"` のメンバー: `${agentLabel} がターミナルで操作中`。
- blockers がまだ取れていない(`undefined`)タスクは `reasons: ["調べています…"]`、`closable: false`。
- `closable` は理由が無いとき true。

シートの決まり(設計書 6.6):
- `["close-check", taskId]` をタスクごとに `useQueries` で取る(開くたびに調べ直す。`gcTime: 0`)。
- 「~/dev/workspaces/<名前> も消す」のチェックボックス(既定は入)。
- 「閉じられる N 件だけ閉じる」: closable のタスクに `closeTask` を順に呼ぶ。終わったら `["tree"]` と `["close-check", *]` を無効化する。N が 0 なら押せない。
- 「ワークスペースを閉じる」: 全行が closable のときだけ押せる。残りに `closeTask`、最後に `closeWorkspace(name, removeDir)`。`dirKept` なら `showNotice(\`${dir} にほかのファイルがあるため、ディレクトリは残しました\`)`。成功したら `onClosed(name)`(Shell は `forget(name)` して、シートを閉じる)。
- 途中の失敗は、シートの下に `errorMessage(e)` を出し、調べ直す。押し直せる。
- 止まる行には「そのタスクを開く」ボタン(`onOpenTask(task)`、シートは閉じる)。

- [ ] **Step 1: 失敗するテストを書く**(`closeWorkspace.test.ts`)— 未コミット 3 → `br-cluster: 未コミットの変更 3 ファイル` で `closable: false`。terminal のメンバー → `zitadel-tf がターミナルで操作中`。blocker 無し → `closable: true`。`undefined` → `調べています…`。
- [ ] **Step 2: 失敗するテストを書く**(`CloseWorkspaceSheet.test.tsx`)
  - タスク 0 件のワークスペース: 「ワークスペースを閉じる」が押せ、押すと `closeWorkspace("empty-ws", true)` と `onClosed("empty-ws")`。
  - `checkClose` が 1 つのタスクにだけ `sampleBlockers` を返す: 「ワークスペースを閉じる」は押せず、「閉じられる 2 件だけ閉じる」で、その 2 件に `closeTask` が呼ばれ、止まるタスクには呼ばれない。
  - terminal のエージェントがいるタスクは、`checkClose` が `[]` でも「閉じられる」に数えない。
  - チェックを外して閉じると `closeWorkspace(name, false)`。
  - `closeTask` が `new ApiError("conflict", "途中で止まりました。もう一度閉じてください")` で失敗すると、その文がシートに出て、ボタンを押し直せる。
  - `closeWorkspace` が `{ dirKept: true, dir: "/Users/me/dev/workspaces/home-lab" }` を返すと、通知に `/Users/me/dev/workspaces/home-lab にほかのファイルがあるため、ディレクトリは残しました`。
- [ ] **Step 3: 失敗を確かめる** — `npx vitest run src/features/workspace/closeWorkspace.test.ts src/features/workspace/CloseWorkspaceSheet.test.tsx` が FAIL。
- [ ] **Step 4: 実装し、Shell に差し込み、Story を置く**(止まるタスクあり、全部閉じられる、タスク 0 件、調べ直しの失敗)。
- [ ] **Step 5: 通るのを確かめる** — `mise run web-test`、`mise run web-lint` が PASS。
- [ ] **Step 6: コミット** — `feat: ワークスペースを閉じるシートを足す`

### Task 9: 規則と設計書を書き直し、全体を確かめる

**Files:**
- Modify: `.claude/rules/web-ui.md`(「画面の骨組み」を、サイドバー 250px・会話のカード・「いま」290px・窓の地とカードの形に書き直す)、`.claude/rules/web-architecture.md`(ディレクトリの説明に `Sidebar`・`NowPanel`・`CloseWorkspaceSheet`、`app/` から `TitleBar` を外す。`localStorage` の `tsumugi.recentWorkspaces` は画面の好みとして置いてよいと書く)、`.claude/rules/desktop-api.md`(公開メソッドの一覧があれば `CloseWorkspace` を足す)、`docs/design.md`(6.7 節の図と説明を新しい形に、画面モックの行に新しいモックを足す。2 節の「ワークスペースを閉じる」と 6.3 節に閉じ方を足す)

- [ ] **Step 1: 4 つのファイルを書き直す。**
- [ ] **Step 2: 全部を流す** — `mise run test`、`mise run lint`、`mise run web-test`、`mise run web-lint` がすべて PASS。
- [ ] **Step 3: 実機で設計書 5 節の機能を 1 つずつ触る** — ワークスペースを作る、タスクを作る(ソロと複数リポ)、状態の点と文言、会話(作業のたたみ、許可、質問、エラー)、入力欄、止める、ターミナルで開く / アプリに戻す、タスクを閉じる、設定、警告の帯、通知、サイドバーを隠す。使い捨てのワークスペースを作って閉じ、`~/dev/workspaces/<名前>` が消え、ghq の本体が残ることを確かめる。
- [ ] **Step 4: コミット** — `docs: 画面の作り直しに合わせて規則と設計書を直す`
