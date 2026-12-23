# 置き場所の設定 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ghq をやめ、リポジトリの置き場所(複数)とワークスペースの置き場所(1 つ)を利用者が設定で決められるようにする。

**Architecture:** `repo.Path` の中身を「本体の絶対パス」に置き換え、名前と画面の見出しはそこから作る。リポジトリの一覧は、新しい `infra/reposcan` が設定の置き場所の下を探して作る。置き場所は `domain/settings` に足し、app が設定を読んで infra に引数で渡す(起動時に固定しない)。PR まわりは origin の URL から GitHub かどうかと `gh -R` の指定を作る。

**Tech Stack:** Go、Wails v3.1.0(フォルダ選択のダイアログ)、React + TypeScript、TanStack Query、Vitest。新しい依存は足さない。

**Spec:** `docs/superpowers/specs/2026-12-23-repo-locations-design.md`

## この計画の範囲

- **入れる**: 設定(リポジトリの置き場所の並び、ワークスペースの置き場所)、初回の設定画面、リポジトリの探し方、`repo.Path` の置き換え、state.json の移行、GitHub かどうかの判定と「GitHub ではない」の表示、`ws_spawn` の `repo` の指定、ghq の一覧をやめること、設計書と rule の更新。
- **入れない**: Windows 対応(次の計画)、origin の無いリポジトリでのタスク、置き場所を変えたときのファイルの移動。

## ビルダーに任された点の決定

- **型の名前**: `repo.Path` の名前は残し、中身を本体の絶対パスに変える。呼び出し側の差分を小さくするため。`Owner()` は `Parent()`(親フォルダ名)に置き換える。`agent.Agent.RepoDir` と `task.Checkout.RepoDir` は残し、常に `Repo.Dir()` と同じ値を入れる(記録の形を変えないため)。
- **同じリポジトリか**: `Path.Equal` で、大文字と小文字を区別せずに比べる。`==` で比べている所(`task/checkout.go`、`workspace.Open`)は `Equal` にする。
- **見出し**: `repo.Label(p, roots)` が、`p` を含む最初の置き場所のフォルダ名 + 相対パスを返す(区切りは `filepath.Separator`)。どの置き場所にも入らなければ絶対パスそのもの。記録には残さず、画面に出すたびに作る(置き場所を変えても古い見出しが残らない)。
- **探す処理**: `infra/reposcan`。置き場所ごとに `filepath.WalkDir`。`.git` がディレクトリなら候補にしてそれ以上入らない。`.git` がファイルなら候補にせず、それ以上入らない。深さ 4、`.` で始まるフォルダとワークスペースの置き場所の下には入らない。実パス(`EvalSymlinks`)で 1 つにまとめる。origin は `git -C <dir> config --get remote.origin.url` で見る(空なら origin なし)。
- **置き場所を固定しない**: `workspacedir.Dirs` から `Root` と `GhqRoot` を取り除き、`Scan` と `Create` に置き場所を引数で渡す。app の Service が設定を読んで渡す。
- **取り込み(`ImportOnce`)**: 起動時と設定の保存のあとに呼ぶ。設定が整っていない(`Ready()` が偽)なら、何もせず取り込み済みにもしない。
- **ghq root の候補**: `infra/ghq` は `Root` だけ残す(`List` と `parseList`、`app/workspace.Ghq` は消す)。初回の設定画面の「候補」と、移行での候補リポジトリの組み立てにだけ使い、失敗しても何も出さない。
- **移行**: `filestore.Open(dir, legacyGhqRoot)` の中で、`version` が 2 より小さければ、先に `state.json` を `state.json.v1-backup` にコピーし、エージェントとチェックアウトの `repo` を `repoDir` で置き換え、ワークスペースの `repos` を `legacyGhqRoot` + 古い値で置き換える(`legacyGhqRoot` がゼロ値なら空にする)。そのあと `version` を 2 にして書き戻す。
- **GitHub の判定**: `infra/github` の `Remote(ctx, dir)`。origin の URL(`https://host/owner/name(.git)`、`git@host:owner/name(.git)`、`ssh://git@host/owner/name(.git)`)から host と owner/name を取る。host が `github.com` なら GitHub。それ以外は `gh auth status --hostname <host>` が成功すれば GitHub、`not logged in` を含む失敗なら GitHub ではない、`gh` が無いなどそれ以外の失敗はエラー(`ErrConflict` で包む)。
- **PR の有無の 3 つ目の状態**: `outcome.Presence`(`Absent` / `Present` / `NotHosted`)。新しいエラーと `code` は足さない。`NotHosted` のリポジトリで「PR を作る」が呼ばれたら `ErrConflict`(「GitHub のリポジトリではないため、PR を作れません」)。
- **フォルダを選ぶ**: `desktop.Service.PickFolder()` が Wails の `application.OpenFileDialog()` でフォルダだけを選ばせる。取り消しは空文字。
- **画面**: 設定が整うまで `Shell` の代わりに `SetupScreen` を出す。設定のダイアログにも同じ置き場所の欄を出す(部品は共有)。

## Global Constraints

- 層の依存方向(desktop → app ← infra / domain)を守る。`app` は `domain` と `app` だけを、`domain` は標準ライブラリと uuid だけを import する。`desktop` は `infra` と `config` を import しない。
- 「nil かつエラー無し」を返さない。新しいドメインエラーと `code` を増やさない。区分の判定は型の述語で書く。
- エージェント名の規則(`[A-Za-z0-9._-]+`)は緩めない。
- 画面の文言、コメント、コミットメッセージは日本語。文言は設計書の通り: 「フォルダ名に使えない文字があります」「origin がありません」「リポジトリがありません」「GitHub のリポジトリではないため、PR は表示しません」。
- 置き場所に初期値を置かない。ghq root は「候補」として出すだけ。
- `internal/desktop` の公開メソッドか型を変えたら、`mise run gen` の生成物もコミットする。`frontend/bindings/` を手で直さない。
- `build/` と `Taskfile.yml` に手を入れない。Go のカバレッジは 80% 以上。自動のテストから本物の gh と GitHub に触れない。

## Review Focus

1. **今の macOS の state.json(version 1、ghq 形式の repo)で起動する**: 移行され、ワークスペース・タスク・エージェント・会話がそのまま開け、`state.json.v1-backup` が残る。→ Task 2 の `TestOpenMigratesV1`。
2. **置き場所の中に `node_modules` のような大きな木や、リポジトリの中の入れ子のリポジトリがある**: リポジトリの中には入らず、深さ 4 で止まる。→ Task 4 の `TestScanStopsAtRepoAndDepth`。
3. **ワークスペースの置き場所がリポジトリの置き場所の中にある**: アプリが作った worktree(`.git` がファイル)を候補に出さない。→ Task 4 の `TestScanSkipsWorkspaceRootAndLinkedWorktrees`。
4. **gh にログインしていない状態で github.com のリポジトリを見る**: 「GitHub ではない」とは出さず、gh の理由を出す。→ Task 7 の `TestRemoteGitHubComNeverNotHosted`。
5. **2 つの置き場所に同じ名前のリポジトリ(`a/api` と `b/api`)を 1 つのタスクで選ぶ**: `a-api` と `b-api` になる。→ Task 1 の `TestPlanCheckoutsUsesParentOnClash`。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `internal/domain/repo/{repo,candidate}.go` | 絶対パスの `Path`、`Label`、候補と選べない理由 |
| `internal/domain/settings/settings.go` | 置き場所の設定と `Ready` |
| `internal/domain/outcome/remote.go` | origin のホストと `Presence` |
| `internal/infra/reposcan/reposcan.go` | 置き場所の下を探す(新規) |
| `internal/infra/filestore/{store,settings,migrate}.go` | 設定の保存と version 2 への移行 |
| `internal/infra/workspacedir/workspacedir.go` | 置き場所を引数で受ける |
| `internal/infra/github/{github,remote}.go` | origin から GitHub の判定と `-R` |
| `internal/infra/ghq/ghq.go` | `Root` だけを残す |
| `internal/app/{workspace,task,outcome,settings}/` | 設定を読んで渡す、`GhqRoot` をやめる、`Presence` |
| `internal/desktop/{service,views}.go`、`main.go` | 画面向けのメソッドと配線 |
| `frontend/src/features/settings/{SetupScreen,LocationsFields}.tsx`ほか | 初回の設定画面、設定のダイアログ、リポジトリの一覧、PR の欄 |
| `docs/design.md`、`.claude/rules/go-architecture.md` | ghq の記述を置き場所の設定に直す |

---

### Task 1: `repo.Path` を本体の絶対パスにする

**Files:**
- Modify: `internal/domain/repo/repo.go`、`internal/domain/task/checkout.go`、`internal/domain/workspace/workspace.go`
- Create: `internal/domain/repo/candidate.go`
- Modify(コンパイルを通す): `internal/app/task/service.go`(`pick` は `RepoDir: c.Repo.Dir()`)、`internal/infra/workspacedir/workspacedir.go`(`scanRepos` は `repo.NewPath(realPath)`)
- Test: `internal/domain/repo/repo_test.go`、`internal/domain/task/checkout_test.go`

**Interfaces:**
- Produces:
  - `func NewPath(raw string) (Path, error)` — 絶対パスで、フォルダ名が `[A-Za-z0-9._-]+` でなければ `ErrValidation`。`filepath.Clean` する。
  - `func FromDir(dir fspath.Abs) (Path, error)` — `NewPath(dir.String())` と同じ。
  - `func (p Path) Dir() fspath.Abs`、`String() string`(絶対パス)、`Name() string`(フォルダ名)、`Parent() string`(親フォルダ名)、`Equal(o Path) bool`(大文字と小文字を区別しない)、`IsZero() bool`
  - `func Label(p Path, roots []fspath.Abs) string`
  - `type Problem int`(`ProblemNone` / `ProblemBadName` / `ProblemNoOrigin`)と `func (Problem) Selectable() bool`、`func (Problem) Message() string`(設計書の文言)
  - `type Candidate struct { Dir fspath.Abs; Path Path; Problem Problem }` — `Path` は `Problem` が `ProblemBadName` のときゼロ値
  - `func Judge(dir fspath.Abs, hasOrigin bool) Candidate`

- [ ] **Step 1: 失敗するテストを書く**

`repo_test.go`:
- `TestNewPath`: `/src/api` は通り `Name()=="api"`、`Parent()=="src"`。`src/api`(相対)、`/src/my app`、`/src/日本語` は `ErrValidation`。
- `TestPathEqualIgnoresCase`: `/Src/API` と `/src/api` は `Equal`。
- `TestLabel`: roots `[/home/me/src, /home/me/ghq]` で `/home/me/ghq/github.com/kukv/tsumugi` は `ghq/github.com/kukv/tsumugi`(区切りは `filepath.Separator` で組んで比べる)。どの root にも入らない `/opt/x` は `/opt/x`。root の前方一致だけで `/home/me/src2/a` を `src` に入れない。
- `TestJudge`: `/src/api` + origin ありは `ProblemNone`、origin なしは `ProblemNoOrigin`(`Path` は入る)、`/src/my app` は `ProblemBadName`(`Path` はゼロ値)。`ProblemBadName.Message()=="フォルダ名に使えない文字があります"`、`ProblemNoOrigin.Message()=="origin がありません"`。

`checkout_test.go`:
- `TestPlanCheckoutsUsesParentOnClash`: `/a/api` と `/b/api` を選ぶと名前が `a-api` と `b-api`、worktree が `<taskDir>/a-api` と `<taskDir>/b-api`。
- 今の `<owner>-<name>` のテストは、`Parent()` を使う形に値を直す。
- `TestPlanCheckoutsRejectsSameRepoIgnoringCase`: `/src/API` と `/src/api` は「同じリポジトリを 2 回」の `ErrValidation`。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/domain/repo/ ./internal/domain/task/`
Expected: FAIL(`FromDir`、`Parent`、`Label`、`Judge` が無い)

- [ ] **Step 3: 実装する**

`repo.go` の `Path` は `dir fspath.Abs` を 1 つ持つ。`Owner()` を消し、`checkout.go` の付け直しを `p.Repo.Parent() + "-" + raw`、重複の判定を `Equal` にする。`workspace.Open` の並べ替えは `String()`、まとめは `Equal`。`FindCheckout` の比較は `c.Repo.String() == ref` のまま(`ws_spawn` が絶対パスで指定する形になる)。パッケージのコメントを「本体の絶対パスで表すリポジトリ」に直す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./... && mise run lint`
Expected: PASS(filestore のテストで ghq 形式の値を使っているものは、絶対パスの値に直す)

- [ ] **Step 5: コミット**

```bash
git add internal/ && git commit -m "refactor: リポジトリを本体の絶対パスで表す"
```

### Task 2: state.json を version 2 に移行する

**Files:**
- Create: `internal/infra/filestore/migrate.go`
- Modify: `internal/infra/filestore/store.go`(`Open` の引数)、`main.go`(呼び出し)
- Test: `internal/infra/filestore/migrate_test.go`

**Interfaces:**
- Produces: `func Open(dir fspath.Abs, legacyGhqRoot fspath.Abs) (s *Store, warning string, err error)`。`stateRow.Version` の新しい値は `2`。

- [ ] **Step 1: 失敗するテストを書く**

- `TestOpenMigratesV1`: version 1 の state.json(エージェントの `repo: "github.com/kukv/tsumugi"`、`repoDir: "/ghq/github.com/kukv/tsumugi"`、チェックアウトも同じ形、ワークスペースの `repos: ["github.com/kukv/tsumugi"]`)を置き、`Open(dir, /ghq)` で開く。タスクのエージェントの `Repo.String()` が `/ghq/github.com/kukv/tsumugi`、ワークスペースの `Repos[0]` も同じ、`state.json.v1-backup` が元の中身と同じ、ファイルの `version` が 2。
- `TestOpenMigratesV1WithoutGhqRoot`: `legacyGhqRoot` がゼロ値なら、ワークスペースの `Repos` は空で、ほかは同じように移る。
- `TestOpenKeepsV2`: version 2 のファイルは書き換えず、backup も作らない。
- `TestOpenFreshStartsAtV2`: ファイルが無ければ version 2 で始まる。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/infra/filestore/ -run TestOpen`
Expected: FAIL

- [ ] **Step 3: 実装する**

`migrate.go` に `func migrateV1(st stateRow, legacyGhqRoot fspath.Abs) stateRow` を置き、`Open` が `Version < 2` のときだけ backup → 移行 → `write` の順で呼ぶ。backup に失敗したら移行せずエラーを返す(元のファイルは残す)。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./internal/infra/filestore/`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/infra/filestore main.go && git commit -m "feat: 保存した状態をリポジトリの絶対パスの形に移す"
```

### Task 3: 置き場所の設定を持つ

**Files:**
- Modify: `internal/domain/settings/settings.go`、`internal/infra/filestore/settings.go`、`internal/app/settings/service.go`
- Test: `internal/domain/settings/settings_test.go`、`internal/infra/filestore/settings_test.go`、`internal/app/settings/service_test.go`

**Interfaces:**
- Produces:
  - `type Locations struct { RepoRoots []fspath.Abs; WorkspaceRoot fspath.Abs }`
  - `func NewLocations(repoRoots []fspath.Abs, workspaceRoot fspath.Abs) (Locations, error)` — `repoRoots` が 0 個か、`workspaceRoot` がゼロ値なら `ErrValidation`。同じパスは 1 つにまとめる(大文字と小文字を区別しない)。
  - `type Settings struct { Terminal TerminalCommand; Locations Locations }` と `func (s Settings) Ready() bool`(`Locations` がゼロ値でない)
  - `app/settings`: `type Dirs interface { EnsureDir(ctx context.Context, dir fspath.Abs) error }`、`NewService(r Repository, d Dirs)`、`func (s *Service) SaveLocations(ctx context.Context, l settings.Locations) error`(ワークスペースの置き場所を作ってから保存する)
  - JSON: `settingsRow` に `repoRoots []string`、`workspaceRoot string`

- [ ] **Step 1: 失敗するテストを書く**

- domain `TestNewLocations`: 0 個、ゼロ値の workspaceRoot は `ErrValidation`。`[/a, /A, /b]` は `[/a, /b]`。`Settings{}.Ready()` は偽、`Locations` を入れれば真。
- filestore `TestSettingsLocationsRoundTrip`: 保存して読み直すと同じ。保存していなければ `Ready()` が偽。
- app `TestSaveLocationsEnsuresWorkspaceRoot`: フェイクの `Dirs` に workspaceRoot が渡ってから保存される。`EnsureDir` が失敗したら保存しない。`SaveLocations` はターミナルのコマンドを変えない。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/domain/settings/ ./internal/infra/filestore/ ./internal/app/settings/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`EnsureDir` の実装は `workspacedir.Dirs`(`os.MkdirAll`、`0o750`)。`main.go` の `appsettings.NewService` に渡す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./...`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/ main.go && git commit -m "feat: リポジトリとワークスペースの置き場所を設定に持つ"
```

### Task 4: 置き場所の下のリポジトリを探す

**Files:**
- Create: `internal/infra/reposcan/reposcan.go`
- Test: `internal/infra/reposcan/reposcan_test.go`

**Interfaces:**
- Consumes: `repo.Judge`(Task 1)
- Produces: `type Scanner struct{}`、`func (Scanner) Scan(ctx context.Context, roots []fspath.Abs, skip fspath.Abs) ([]repo.Candidate, error)` — 並びは roots の順、その中は相対パスの順。無い root は飛ばす(エラーにしない)。`func (Scanner) Count(ctx context.Context, root fspath.Abs) (exists bool, repos int, err error)` — 設定画面の「N 個」用。

- [ ] **Step 1: 失敗するテストを書く**

テストでは `git init` と `git remote add origin` で本物のリポジトリを `t.TempDir()` に作る。
- `TestScanFindsReposWithOrigin`: `root/a`(origin あり)、`root/b`(origin なし)、`root/my app`(origin あり)が、それぞれ `ProblemNone`、`ProblemNoOrigin`、`ProblemBadName`。
- `TestScanStopsAtRepoAndDepth`: `root/a/nested`(a の中の入れ子のリポジトリ)は出ない。`root/1/2/3/4/r` は出ず、`root/1/2/3/r` は出る。`root/.cache/r` は出ない。
- `TestScanSkipsWorkspaceRootAndLinkedWorktrees`: `skip` に `root/work` を渡すと、その下は出ない。`git worktree add root/wt` で作った `.git` がファイルのフォルダは出ない。
- `TestScanDedupesOverlappingRoots`: roots `[root, root/sub]` で `root/sub/r` は 1 回だけ。
- `TestCount`: 無い root は `exists=false`、ある root はリポジトリの数(選べないものも数える)。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/infra/reposcan/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`filepath.WalkDir` で、深さは root からの区切りの数で数える。origin は `git -C <dir> config --get remote.origin.url`(終了コード 1 は「無い」)。ctx が取り消されたら止める。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./internal/infra/reposcan/ && mise run lint`
Expected: PASS(depguard の infra の許可に `reposcan` を足す)

- [ ] **Step 5: コミット**

```bash
git add internal/infra/reposcan .golangci.yml && git commit -m "feat: 置き場所の下のリポジトリを探す"
```

### Task 5: ワークスペースが設定の置き場所を使う

**Files:**
- Modify: `internal/app/workspace/service.go`、`internal/app/workspace/workspacetest/fake.go`、`internal/infra/workspacedir/workspacedir.go`、`internal/infra/ghq/ghq.go`(`List` と `parseList` を消す)
- Test: `internal/app/workspace/service_test.go`、`internal/infra/workspacedir/workspacedir_test.go`

**Interfaces:**
- Consumes: `settings.Settings.Ready`、`Locations`(Task 3)、`reposcan.Scanner`(Task 4。app では interface で受ける)
- Produces:
  - `Dirs.Scan(ctx context.Context, root fspath.Abs, repoRoots []fspath.Abs) ([]workspace.Workspace, error)`、`Dirs.Create(ctx context.Context, root fspath.Abs, name workspace.Name) (fspath.Abs, error)`
  - `type RepoScanner interface { Scan(ctx context.Context, roots []fspath.Abs, skip fspath.Abs) ([]repo.Candidate, error) }`
  - `type SettingsReader interface { Load(ctx context.Context) (settings.Settings, error) }`
  - `NewService(r Repository, d Dirs, rs RepoScanner, st SettingsReader, ts TaskLister)`
  - `func (s *Service) Repos(ctx context.Context) ([]repo.Candidate, error)` — 設定が整っていなければ空
  - `var ErrNotReady = fmt.Errorf("%w: 先にリポジトリとワークスペースの置き場所を決めてください", domain.ErrConflict)`(`Create` が返す)

- [ ] **Step 1: 失敗するテストを書く**

- `TestImportOnceWaitsForSettings`: 設定が整っていなければ `Scan` を呼ばず、取り込み済みにもしない。整ったあとの呼び出しで取り込む。
- `TestCreateUsesWorkspaceRoot`: `Dirs.Create` に設定の `WorkspaceRoot` が渡る。整っていなければ `ErrNotReady`。
- `TestReposPassesRootsAndSkip`: `RepoScanner` に `RepoRoots` と `WorkspaceRoot` が渡る。
- workspacedir `TestScanTakesLinksUnderAnyRepoRoot`: 2 つの repoRoots のどちらかの下を指すリンクは取り込み、どちらの下でもないリンクは取り込まない。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/app/workspace/ ./internal/infra/workspacedir/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`ImportOnce` は設定を読み、`Ready()` が偽なら `return nil`。`main.go` で `workspacedir.Dirs{}` と `reposcan.Scanner{}` を渡し、起動時の `ImportOnce` の `ghqRoot` の条件を取り除く。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./...`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/ main.go && git commit -m "feat: ワークスペースが設定の置き場所を使う"
```

### Task 6: タスクが ghq に頼らない

**Files:**
- Modify: `internal/app/task/service.go`、`internal/app/task/promote.go`、`internal/mcp/server.go`(`repo` の説明)、`main.go`
- Test: `internal/app/task/service_test.go`、`internal/app/task/promote_test.go`、`internal/mcp/server_test.go`

**Interfaces:**
- Produces: `task.Deps` から `GhqRoot` を取り除く。`errNoGhq` を消す。`ws_spawn` の `repo` の説明は「作業するリポ。タスクで選んだリポの名前か、本体の絶対パス」。

- [ ] **Step 1: 失敗するテストを書く**

- `TestCreateFetchesRepoDir`: `RepoChoice{Repo: /src/api}` で、`Git.Fetch` に `/src/api` が渡り、チェックアウトの `RepoDir` も `/src/api`。
- 今の「ghq が無いと ErrConflict」のテスト(Create と Promote)を消す。
- `TestSpawnFindsCheckoutByAbsolutePath`(orchestration か task のテストの今の場所に合わせる): `repo` に本体の絶対パスを渡すと、そのチェックアウトに起動する。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/app/task/ ./internal/app/orchestration/ ./internal/mcp/`
Expected: FAIL(`GhqRoot` を渡しているテストのコンパイルが通らない)

- [ ] **Step 3: 実装する**

`pick` は Task 1 で `c.Repo.Dir()` にしてある。`GhqRoot.IsZero()` の分岐を消す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./... && mise run lint`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/ main.go && git commit -m "refactor: タスクを作るときに ghq を使わない"
```

### Task 7: origin から GitHub かどうかを決める

**Files:**
- Create: `internal/domain/outcome/remote.go`、`internal/infra/github/remote.go`
- Modify: `internal/infra/github/github.go`、`internal/app/outcome/service.go`、`internal/app/outcome/outcometest/fake.go`
- Test: `internal/domain/outcome/remote_test.go`、`internal/infra/github/remote_test.go`、`internal/app/outcome/service_test.go`

**Interfaces:**
- Produces:
  - domain: `type Remote struct{ ... }`、`func NewRemote(host, owner, name string, github bool) Remote`、`func (Remote) IsGitHub() bool`、`func (Remote) Slug() string`(`host/owner/name`)
  - domain: `type Presence int`(`Absent` / `Present` / `NotHosted`)、`IsPresent()`、`IsNotHosted()`
  - `func ParseOriginURL(raw string) (host, owner, name string, err error)`(domain。形が分からなければ `ErrValidation`)
  - app `outcome.GitHub` に `Remote(ctx context.Context, repoDir fspath.Abs) (outcome.Remote, error)` を足し、`PullRequests(ctx, r outcome.Remote, head branch.Name)`、`CreatePullRequest(ctx, r outcome.Remote, head, base branch.Name, title, body string)` に変える
  - app: `func (s *Service) PullRequest(ctx context.Context, id agent.ID) (outcome.PullRequest, outcome.Presence, error)`
  - `var errNotHosted = fmt.Errorf("%w: GitHub のリポジトリではないため、PR を作れません", domain.ErrConflict)`

- [ ] **Step 1: 失敗するテストを書く**

- domain `TestParseOriginURL`: `https://github.com/kukv/tsumugi.git`、`git@github.com:kukv/tsumugi.git`、`ssh://git@ghe.example.com/team/api`、`https://gitlab.com/group/sub/api.git` は host と owner/name(GitLab のサブグループは owner が `group/sub`)。`/local/path` は `ErrValidation`。
- infra `TestRemoteGitHubComNeverNotHosted`: host が `github.com` なら、gh の結果に関わらず `IsGitHub()` が真(gh を呼ばない)。
- infra `TestRemoteAsksGhForOtherHosts`: 差し替えた run が `gh auth status --hostname ghe.example.com` を受け、成功なら GitHub、`not logged in to gitlab.com` を含む失敗なら GitHub ではない、`executable file not found` なら `ErrConflict`。
- infra `TestPullRequestsUsesSlug`: `-R ghe.example.com/team/api` で呼ぶ。
- app `TestPullRequestNotHosted`: `Remote` が GitHub でなければ `PullRequests` を呼ばずに `NotHosted`。
- app `TestCreatePullRequestRefusesNotHosted`: push する前に `errNotHosted`。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/domain/outcome/ ./internal/infra/github/ ./internal/app/outcome/`
Expected: FAIL

- [ ] **Step 3: 実装する**

`Remote` の origin は `git -C <repoDir> config --get remote.origin.url` で読む(`infra/github` の中で git を呼ぶ。origin が無ければ `ErrConflict`)。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./...`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add internal/ && git commit -m "feat: origin から GitHub のリポジトリかを決める"
```

### Task 8: 画面向けのメソッドと配線

**Files:**
- Modify: `internal/desktop/service.go`、`internal/desktop/views.go`、`main.go`、`frontend/bindings/`(生成)
- Test: `internal/desktop/service_test.go`、`internal/desktop/views_test.go`

**Interfaces:**
- Consumes: Task 3〜7 の Service のメソッド
- Produces(画面から呼ぶ):
  - `Repos() ([]RepoOptionView, error)` — `GhqRepos` を置き換える。`RepoOptionView{ Path, Name, Label, Problem string }`(`Problem` は空か `Message()` の文)
  - `SettingsView` に `RepoRoots []string`、`WorkspaceRoot string`、`Ready bool` を足す
  - `SaveLocations(in LocationsInput) error`(`LocationsInput{ RepoRoots []string; WorkspaceRoot string }`)。保存のあと `ImportOnce` を呼ぶ
  - `CheckLocation(path string) (LocationView, error)`(`LocationView{ Exists bool; Repos int }`)
  - `SuggestedRepoRoot() string`(ghq root。分からなければ空)
  - `PickFolder() (string, error)`
  - `PullRequestView` に `NotHosted bool` を足す
  - `AgentView` と `need_base` の `repo` には、`repo.Label` で作った見出しを入れる。`CreateTaskInput` の `RepoInput.Repo` は絶対パス

- [ ] **Step 1: 失敗するテストを書く**

- `TestReposView`: 候補 3 つ(選べる、origin なし、名前が不正)が、`Label` と `Problem` の文つきで並ぶ。
- `TestSaveLocationsImports`: 保存のあとに取り込みが走る。空の `RepoRoots` は `validation`。
- `TestPullRequestViewNotHosted`: `NotHosted` が真で、`Exists` は偽。
- `TestAgentViewUsesLabel`: エージェントの `Repo` が見出しになる。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `go test ./internal/desktop/`
Expected: FAIL

- [ ] **Step 3: 実装して生成する**

`main.go` で `ghq.Ghq{}.Root` は `SuggestedRepoRoot` と `filestore.Open` の `legacyGhqRoot` にだけ渡す。起動時の「ghq が見つかりません」の warning を消す。`mise run gen` を流す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `go test ./... && mise run lint && cd frontend && npx tsc --noEmit`
Expected: Go は PASS。tsc は `ghqRepos` を使う画面で落ちる(Task 9 で直す)。

- [ ] **Step 5: コミット**

```bash
git add internal/ main.go frontend/bindings && git commit -m "feat: 置き場所の設定を画面から使えるようにする"
```

### Task 9: 初回の設定画面とリポジトリの一覧

**Files:**
- Create: `frontend/src/features/settings/LocationsFields.tsx`、`frontend/src/features/settings/SetupScreen.tsx`(と `.test.tsx`、`.stories.tsx`)
- Modify: `frontend/src/api/client.ts`、`frontend/src/app/Shell.tsx`(か、その親で出し分け)、`frontend/src/features/settings/SettingsDialog.tsx`、`frontend/src/features/task/RepoPicker.tsx`、`frontend/src/ui/SearchList.tsx`(`RepoName`)、成果の欄の PR の行
- Test: 各 `.test.tsx`

**Interfaces:**
- Consumes: Task 8 のメソッド
- Produces: `api.repos()`、`api.saveLocations()`、`api.checkLocation()`、`api.suggestedRepoRoot()`、`api.pickFolder()`。クエリのキーは `["repos"]`(`["ghq-repos"]` を置き換える)と `["settings"]`

- [ ] **Step 1: 失敗するテストを書く**

- `SetupScreen`: 設定が整っていなければ `SetupScreen` が出て、`Shell` は出ない。「置き場所を足す」でフォルダを選ぶと、行に「N 個」が出る。リポジトリが 0 個の置き場所の行には「リポジトリがありません」。全部で 0 個なら「始める」が押せない。ワークスペースの置き場所が無ければ「フォルダがありません。始めるときに作ります」。`suggestedRepoRoot` があれば「候補: <パス>」を押して足せる。「始める」で `saveLocations` が呼ばれ、`["settings"]` と `["tree"]` が取り直される。
- `SettingsDialog`: 同じ `LocationsFields` が出て、置き場所を外して保存できる。
- `RepoPicker`: 選べない候補は一覧に出るが押せず(`aria-disabled`)、理由の文が出る。表示は `Label`、選んだ値は `Path`。
- PR の行: `notHosted` なら「GitHub のリポジトリではないため、PR は表示しません」と出し、「PR を作る」を出さない。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `mise run web-test`
Expected: FAIL

- [ ] **Step 3: 実装する**

`RepoName` は `Label` を区切り文字(`/` と `\` の両方)で分けて、最後をリポジトリ名、残りを薄い字で出す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `mise run web-test && mise run web-lint && cd frontend && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add frontend && git commit -m "feat: 初回の設定画面で置き場所を決める"
```

### Task 10: 設計書と rule を直す

**Files:**
- Modify: `docs/design.md`(ghq と `~/dev/workspaces` の記述、取り込み、リポジトリの選び方)、`.claude/rules/go-architecture.md`(層の図の `ghq`、Repository の表の `workspace.Ghq`、`reposcan`、`config.WorkspacesRoot`、「ghq の本体の checkout」の言い回し)、`internal/config/config.go`(`WorkspacesRoot` を消す)、`CLAUDE.md`(変わる所があれば)

- [ ] **Step 1: `grep -rn -i 'ghq' docs/design.md .claude/rules internal main.go` で残りを洗い、置き場所の設定の言い方に直す**

`infra/ghq` の `Root`(候補と移行)だけは残る旨を rule に書く。

- [ ] **Step 2: 確かめる**

Run: `go test ./... && mise run lint && mise run web-test`
Expected: PASS

- [ ] **Step 3: 手で確かめる**

`mise run dev` で、今の state.json のまま起動して移行されることと、設定画面で置き場所を外して付け直せることを見る(設計書の「確かめること」1〜5)。

- [ ] **Step 4: コミット**

```bash
git add docs .claude/rules internal CLAUDE.md && git commit -m "docs: ghq の記述を置き場所の設定に直す"
```
