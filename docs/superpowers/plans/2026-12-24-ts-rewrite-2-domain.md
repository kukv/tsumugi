# 段階 2: domain を TS に移す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go の `internal/domain` の規則を、Go のテストごと `backend/src/domain/` に訳す。Go 版には触れない。

**Architecture:** パッケージごとに 1 つのディレクトリにし、ファイル名・関数名・テストの名前を Go に合わせる（レビューで Go と並べて読めるようにするため）。domain は普通の TS だけで書き、外の依存を持たない。決まりは `.claude/rules/ts-domain.md` に書き、後の段階のエージェントにも読ませる。

**Tech Stack:** TypeScript 5.9、`bun:test`（`mise run ts:test`）、`tsc --noEmit`（`mise run ts:typecheck`）

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`（4 節の段階 2、5.1 節、5.2 節）

## Global Constraints

- Go のコード（`internal/`、`main.go`）と `frontend/` には触れない。
- domain は `backend/src/domain/` の中だけを import する。例外は `fspath` が `node:path` を使うことだけ（Go の `path/filepath` に当たる）。npm の依存は足さない（UUID の解釈と UUIDv7 の採番も自前で書く。乱数は `globalThis.crypto.getRandomValues`）。Bun と Electrobun に固有の API（`Bun.*`、`bun:*`）は domain の本体で使わない（テストでは使ってよい）。
- 配置: Go の `internal/domain/<pkg>/<file>.go` → `backend/src/domain/<pkg>/<file>.ts`、テストは `<file>.test.ts` を隣に置く。`internal/domain/errors.go` → `backend/src/domain/errors.ts`。
- 名前: 型は Go と同じ PascalCase、関数とメソッドは Go の名前の先頭を小文字にする（`NewName` → `newName`、`IsZero` → `isZero`、`String()` → `toString()`）。他のパッケージからは `import * as branch from "../branch/branch"` の形で使い、`branch.newName(...)` と書く（Go の `branch.NewName` と並べて読める）。
- エラー: `errors.ts` に `DomainError`（`Error` の子）と、その子の `ValidationError`・`NotFoundError`・`ConflictError` を置く。`message` は Go の `err.Error()` と同じ文字列にする（Go が `fmt.Errorf("%w: 詳細", domain.ErrValidation)` なら `"入力が正しくありません: 詳細"`）。生成は `new ValidationError("詳細")`、元のエラーは `{ cause }` で持つ。Go の `%q` は、`strconv.Quote` と同じ規則（表示できる Unicode はそのまま、制御文字は `\t` `\x7f` などに逃がす）の `quote(s)` を `errors.ts` に 1 つ置いて使う（`JSON.stringify` は `\u007f` になり、Go とずれる）。Go で `(T, error)` を返す関数は、TS では `T` を返し、失敗は投げる。Go の `errors.Is(err, domain.ErrValidation)` は `instanceof ValidationError` にする。新しい種類のエラーを足さない。
- 不在: `undefined` と `null` で「無い」を返さない（CLAUDE.md の原則 2 の読み替え）。Go のゼロ値と `IsZero()` を持つ値オブジェクトは、TS でも空の値と `isZero()` を持たせる（`agent.SessionID` の空の値など）。Go の comma-ok `(T, bool)` は `{ ok: true; value: T } | { ok: false }` を返す（型は `errors.ts` の隣の `backend/src/domain/maybe.ts` に `Maybe<T>` として 1 つだけ置く）。
- 値オブジェクト: `#value` のような private フィールドを持つクラスにし、コンストラクタは外から呼べないようにする（生成は `newXxx` / `parseXxx` だけ）。private フィールドで型が名目的になり、`task.ID` と `agent.ID` を取り違えない。比べるときは `equals(other)` を持たせ、`===` で比べない。Go で値オブジェクトを `map` のキーにしているところ（`map[fspath.Abs]Dirtiness` など）は、文字列の形（`toString()`）をキーにした `Map` にし、意味を変えない。
- 集約と更新: フィールドは `readonly`、配列は `readonly T[]`。更新のメソッドは新しい値を返し、元を変えない（Go の値レシーバと `slices.Clone` に当たる）。
- 区分: `type Status = "stopped" | "starting" | ...` の文字列の union と、`parseStatus(raw)`、述語の関数（`isWaiting(s)`）を同じモジュールに置く。モジュールの外で `===` で比べない（`.claude/rules/go-domain.md` の区分の決まりと同じ）。呼び出し元の無い述語も消さない。
- 文字数: Go が rune で数えるところ（`utf8.RuneCountInString`、`[]rune`、`for _, r := range s`）は、TS ではコードポイントで数える（`[...s].length`、`for (const r of s)`）。`s.length`（UTF-16 の単位）で数えない。
- 時刻は `Date`、`time.Duration` はミリ秒の `number`。`json.RawMessage` は、JSON として読んだ値の `unknown` にする（SDK が渡すのは文字列ではなく値のため）。Go のテストが JSON の文字列で比べているところは、JSON として等しいか（`toEqual`）で比べる。
- テストの訳し方: Go の `func TestXxx` 1 つを `describe("TestXxx", ...)` にし、`t.Run("名前", ...)` と表の行をそれぞれ `test("名前", ...)` にする（表の行に名前が無ければ入力の値を名前にする）。入力の値と期待する値は Go のテストのまま写す。Go のテストを足したり減らしたりしない。訳せないものがあれば、報告にその理由を書く。
- 各タスクの報告には、Go のテスト関数と TS の `describe` の対応表を入れる。
- コメントは日本語。Go のコメントのうち、規則の理由を説明しているものは訳して残す。

## Review Focus

1. 日本語や絵文字を含む名前（タスク名、表示名、ブランチ名、時系列の要約） → Go と同じ文字数で切り、同じ判定になる（`s.length` で数えると絵文字で 1 文字ずれる）。T1 と T4 と T6 で、絵文字を含む場合のテストを 1 つずつ足す（Go に無いテストのうち、足してよいのはこれだけ）。
2. Windows のパス（`C:\`、`/c/`、UNC、大文字小文字）が混ざったガードの判定 → Go と同じ結果（T3。Go のテストを訳せば押さえられる）。
3. 値オブジェクトを `Map` のキーや配列の検索に使う → 同じパスの別のインスタンスでも同じものとして見つかる（T1 の `fspath` と T6 の `Blockers` で、別々に作った同じパスで引くテストを足す）。
4. 画面に出るエラーの文 → Go と同じ文字列（各タスクで、エラーを投げるテストは `message` も比べる。Go のテストが文を比べていなくても、最低 1 つは比べる）。
5. domain が外に依存する → 境界のテストが落ちる（T1）。

---

### Task 1: 基礎（エラー、`Maybe`、ID、`fspath`、`branch`、`settings`、`command`）と決まり

**Files:**
- Create: `backend/src/domain/errors.ts`、`backend/src/domain/maybe.ts`、`backend/src/domain/id.ts`（UUID の解釈・文字列化・UUIDv7 の採番・採番時刻）
- Create: `backend/src/domain/fspath/fspath.ts`、`branch/branch.ts`、`settings/settings.ts`、`command/command.ts` とそれぞれの `.test.ts`
- Create: `backend/src/domain/boundary.test.ts`
- Create: `.claude/rules/ts-domain.md`
- Test: Go の `internal/domain/{fspath,branch,settings,command}/*_test.go` の訳

**Interfaces:**
- Produces: `DomainError`、`ValidationError`、`NotFoundError`、`ConflictError`、`quote(s: string): string`（`errors.ts`）、`Maybe<T>`（`maybe.ts`）
- Produces: `id.ts` の `parseUUID(raw: string): string`（正規の小文字の 36 文字にして返す。正しくなければ `ValidationError` を投げる側は各パッケージ）、`newUUIDv7(now?: Date): string`、`uuidV7Time(uuid: string): Date`。T5 と T6 の `agent.ID` / `task.ID` がこれを使う。
- Produces: `fspath.Abs`（`newAbs`、`toString`、`join`、`isZero`、`equals`）、`branch.Name`（`newName`、`suffixed`、`isZero`、`equals`）、`settings` と `command` の公開の関数と型（Go と同じ名前の規則で）

- [ ] **Step 1: 境界のテストを書く**

`boundary.test.ts`: `backend/src/domain/` の下の `.test.ts` 以外の `.ts` をすべて読み、`import` と `export ... from` の行の指す先が次のどれかであることを確かめる。外れたらファイル名と行を出して落とす。
- `./` か `../` で始まり、解決した先が `backend/src/domain/` の中
- `node:path`（`fspath/fspath.ts` からだけ）

- [ ] **Step 2: Go のテストを訳し、落ちることを確かめる**

`fspath`、`branch`、`settings`、`command` の Go のテストを Global Constraints の訳し方で訳す。`branch` の「git と同じ判定か」のテストは、`Bun.spawnSync(["git", "check-ref-format", "--branch", raw], { cwd: 空の一時ディレクトリ })` で流し、git が無ければ `test.skip` にする（Go と同じく `@` は比べない）。
Review Focus 1: `branch.newName("🍣-修正")` が通る。Review Focus 3: `fspath.newAbs("/a/b/")` と `fspath.newAbs("/a/b")` が `equals` で等しく、片方の `toString()` をキーにした `Map` からもう片方で引ける。Review Focus 4: `branch.newName("a..b")` の `message` が Go と同じ（`入力が正しくありません: ブランチ名 "a..b" は使えません（「..」を含んでいます）`）。`quote` のテストに、制御文字（`"a\tb"`、`"\x7f"`）と日本語を含む場合を足し、Go の `strconv.Quote` の結果と同じ文字列を期待値にする。

Run: `mise run ts:test`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: 実装する**

- `fspath.newAbs`: `node:path` の `isAbsolute` で確かめる（Go の `filepath.IsAbs` と同じく、動いている OS で決まる）。整え方は Go の `filepath.Clean` に合わせる（末尾の区切りを落とす、`.` と `..` を畳む、区切りを重ねない）。`node:path` の `normalize` は末尾の区切りを残すので、そのままは使わない。
- 残りは Go の本体を Global Constraints に沿って訳す。

- [ ] **Step 4: 決まりを書く**

`.claude/rules/ts-domain.md`: 先頭に `paths: ["backend/src/domain/**/*.ts"]` の frontmatter を付け、Global Constraints のうち domain の書き方の決まり（配置、名前、エラー、不在、値オブジェクト、集約と更新、区分、文字数、時刻と JSON、依存の境界）を、`.claude/rules/go-domain.md` と同じ形（Rule / Why / How to apply / 関連）で書く。`go-domain.md` の中身（リッチドメイン、述語を消さない、など）は「`go-domain.md` と同じ」と書いて指し、写さない。

- [ ] **Step 5: 通ることを確かめる**

Run: `mise run ts:test && mise run ts:typecheck`
Expected: PASS、型エラーなし

- [ ] **Step 6: Commit**

```bash
git add backend/src/domain .claude/rules/ts-domain.md
git commit -m "feat: TS 版の domain の基礎と、fspath・branch・settings・command を移す"
```

---

### Task 2: `repo` と `workspace`

**Files:**
- Create: `backend/src/domain/repo/{repo,candidate}.ts`、`backend/src/domain/workspace/workspace.ts` とテスト
- Test: Go の `internal/domain/{repo,workspace}/*_test.go` の訳

**Interfaces:**
- Consumes: T1 の `errors`、`fspath`
- Produces: `repo.Path`、`repo.judge`、`repo.label` ほか Go と同じ公開の名前、`workspace.Name`、`workspace.open` ほか

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）
- [ ] **Step 2: 実装する**（Go の本体を訳す）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の domain に repo と workspace を移す"`）

---

### Task 3: `guard`（フックの判定と、パスの書き方）

**Files:**
- Create: `backend/src/domain/guard/{guard,pathstyle}.ts` とテスト
- Test: Go の `internal/domain/guard/*_test.go` の訳

**Interfaces:**
- Produces: `guard.decide(req: Request, scope: Scope, resolve: (p: string) => string): Decision`、`guard.Request`、`guard.Scope`、`guard.Decision`、`guard.styleOf`、`guard.PathStyle`（区分なので union にし、Go のメソッド `Canon` / `Key` / `IsAbs` / `IsWindows` は `canon(style, p)` などの関数にする）（Go の `Decide` の引数の関数と同じ役割。段階 4 で SDK の PreToolUse から呼ぶ）

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）

`guard` は OS ではなくパスの形で書き方を選ぶ（`go-domain.md`）。テストは macOS の上でも Windows の書き方の場合を全部流す。

- [ ] **Step 2: 実装する**

コマンドの文字列の分け方（引用符、`env` などの前置き、`git -C` などの値を取るオプション）は Go の実装を 1 行ずつ訳す。正規表現に書き換えない。

- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の domain にフックの判定を移す"`）

---

### Task 4: `timeline`

**Files:**
- Create: `backend/src/domain/timeline/{event,item,digest,ask,question}.ts` とテスト
- Test: Go の `internal/domain/timeline/*_test.go` の訳

**Interfaces:**
- Produces: `timeline.Event`、`timeline.build`、`timeline.Kind` / `Role` / `Outcome` / `ItemKind` / `PermissionStatus` と述語、`timeline.Question`、`timeline.answeredInput(toolName: string, input: unknown, answers: ReadonlyMap<string, string>): unknown` ほか。`Event` の `input` / `output` は `unknown`、`answers` は `ReadonlyMap<string, string>`。

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）

Review Focus 1: `digest` の要約の切り詰めで、絵文字を含む文を Go と同じ文字数で切るテストを足す。

- [ ] **Step 2: 実装する**（Go の本体を訳す。`runeLen` はコードポイントで数える）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の domain に時系列を移す"`）

---

### Task 5: `agent` と `outcome`

**Files:**
- Create: `backend/src/domain/agent/{agent,transition}.ts`、`backend/src/domain/outcome/{changes,checks,pullrequest,remote}.ts` とテスト
- Test: Go の `internal/domain/{agent,outcome}/*_test.go` の訳

**Interfaces:**
- Consumes: T1 の `id`、`branch`、`fspath`、T2 の `repo`、T4 の `timeline`
- Produces: `agent.ID`（`newID`、`parseID`、`issuedAt`）、`agent.Name`、`agent.SessionID`（空の値と `isZero`）、`agent.Status` と述語と `next`、`agent.Agent` と更新のメソッド（`withSession` ほか）、`agent.Agent` の `session(): Maybe<SessionID>`、`outcome.parseOriginURL` ほか

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）
- [ ] **Step 2: 実装する**（Go の本体を訳す。`agent.newID` は `id.newUUIDv7()`）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: Commit**（`git commit -m "feat: TS 版の domain にエージェントと成果を移す"`）

---

### Task 6: `task`

**Files:**
- Create: `backend/src/domain/task/{task,name,title,branch,checkout,close,promote,route,spawn}.ts` とテスト
- Test: Go の `internal/domain/task/*_test.go` の訳

**Interfaces:**
- Consumes: T1〜T5 のすべて
- Produces: `task.ID`、`task.Name`（`dirName`）、`task.dirFor`、`task.Task`（`createSolo` ほかの生成、`resolveBranch`、`blockers(d: ReadonlyMap<string, Dirtiness>)`（キーは `fspath.Abs` の `toString()`）、`requireClosable`、`findCheckout`、`replaceAgent`、`displayName` ほか）、`task.Mode` と述語、`task.Dirtiness`

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**（Run: `mise run ts:test` / Expected: FAIL）

Review Focus 1: `title` の 100 文字の上限で、絵文字を含む 100 文字が通り、101 文字が `ValidationError` になるテストを足す。Review Focus 3: `blockers` に渡す `Map` を、タスクの持つパスとは別に作った `fspath.Abs` の `toString()` で組んでも、同じ結果になるテストを足す。

- [ ] **Step 2: 実装する**（Go の本体を訳す）
- [ ] **Step 3: 通ることを確かめる**（Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS）
- [ ] **Step 4: 訳し残しが無いことを確かめる**

Run: `grep -rhc '^func Test' internal/domain --include='*_test.go' | paste -sd+ - | bc` と、`grep -rhoE '^describe\("Test[A-Za-z0-9_]+' backend/src/domain | sort -u | wc -l`
Expected: 2 つの数が同じ（Go の `Test` 関数が全部 TS の `describe` になっている）

- [ ] **Step 5: Commit**（`git commit -m "feat: TS 版の domain にタスクを移す"`）
