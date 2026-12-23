# 入力欄のスラッシュ候補 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 会話の入力欄で `/` を打ったら、そのエージェントで使えるスキルとスラッシュコマンドを候補に出し、キーボードで選んで入れられるようにする。

**Architecture:** エージェントのプロセスを起動した直後に、CLI へ `control_request` の `initialize` を送り、返ってきた `commands` を `session.Manager` がエージェントごとに持つ。取れた一覧はアプリ全体で 1 つの「最後の一覧」として `commands.json` に残し、自分の一覧が無いエージェントにはそれを返す。画面は `desktop.Service.Commands` で一覧を取り、`Composer` が絞り込んで出す。

**Tech Stack:** Go(Wails v3)、React + TanStack Query、Vitest + Testing Library。

**Spec:** `docs/superpowers/specs/2026-12-23-slash-suggest-design.md`

## Global Constraints

- 層と依存方向: desktop → app ← infra。domain は横断の依存を持たない(`.claude/rules/go-architecture.md`)。
- `internal/desktop` を変えたら `mise run gen` で `frontend/bindings/` を作り直してコミットする。bindings は手で直さない。
- 候補から外す画面専用のコマンド: `doctor`、`color`、`focus`、`reload-plugins`。
- 一覧が取れない・壊れているときは、エラーにせず空として扱う(入力欄の邪魔をしない)。
- 一覧はタイムラインに記録しない。
- 文言・コメント・コミットメッセージは日本語。
- 録画(`testdata`)にホームディレクトリのパス、利用者の MCP サーバー名、メールアドレス、利用者のスキル名を残さない。

## Review Focus

- **変換中の Enter / ↑↓**: 候補が出ていても、`isComposing` が真か keyCode 229 のキーは触らず、変換の確定だけが起きる。→ Task 7 のテストで確かめる。
- **候補が 0 件のときの Enter**: 絞り込んで 1 件も無ければ候補を閉じ、Enter はいつもどおり改行する。→ Task 7。
- **`initialize` を送ってもプラグインのフックが効く**: 送る行で CLI の設定が変わり、同梱プラグインの PreToolUse フックが効かなくなるのが一番怖い。→ Task 2 で hook-deny の録画を録り直して確かめる。
- **壊れた `commands.json`**: 読めなくても、ログに残して空を返し、アプリは普通に動く(`Store.Open` のように起動を止めない)。→ Task 3・Task 4。
- **一覧を取る前にプロセスが終わる**: 一覧のチャネルは値を流さないまま閉じ、Manager の見張りは止まる(漏れない)。→ Task 4 のテスト。

---

### Task 1: domain に Command を置く

**Files:**
- Create: `internal/domain/command/command.go`
- Test: `internal/domain/command/command_test.go`
- Modify: `.claude/rules/go-domain.md`(例外の一覧と、ビジネスロジックの一覧に足す)

**Interfaces:**
- Produces:
  - `type Command struct { Name, Description, ArgumentHint string }`(CLI から届く中身なので生の `string`。go-domain の「CLI から届く記録の中身」の例外に足す)
  - `func (c Command) IsUsable() bool` — 画面専用の 4 つ(`doctor` / `color` / `focus` / `reload-plugins`)なら偽
  - `func Usable(cmds []Command) []Command` — `IsUsable` なものだけを元の順で返す。0 件でも非 nil
  - `func Prefer(own, fallback []Command) []Command` — `own` が 1 件以上なら `own`、無ければ `fallback`(どちらも空なら非 nil の空)

- [ ] **Step 1: 失敗するテストを書く**

`TestUsableDropsScreenOnly`: `doctor` / `color` / `focus` / `reload-plugins` / `compact` / `superpowers:brainstorming` を渡すと `compact`・`superpowers:brainstorming` だけが順に残る。`plugin:doctor` のように名前空間の付いたものは残る。
`TestPrefer`: own が 1 件 → own、own が空 → fallback、両方空 → `len == 0 && != nil`。

- [ ] **Step 2: 失敗を確かめる** — Run: `go test ./internal/domain/command/` / Expected: FAIL(パッケージが無い)
- [ ] **Step 3: 実装する**(画面専用の名前は非公開の集合で持つ)
- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/domain/command/` / Expected: PASS
- [ ] **Step 5: rule を直す** — `go-domain.md` の「CLI から届く記録の中身」に `command.Command` の各フィールドを、ビジネスロジックの例に「使えるコマンドの判定(`Command.IsUsable`)と一覧の選び方(`command.Prefer`)」を足す。パッケージの一覧に `command` を足す。
- [ ] **Step 6: コミット** — `feat: 使えるスラッシュコマンドを domain で決める`

### Task 2: CLI から一覧を受け取る(infra/claude と Process の口)

**Files:**
- Modify: `internal/app/session/cli.go`(`Process` に `Commands` を足す)
- Modify: `internal/app/session/sessiontest/fake.go`(フェイクに足す)
- Modify: `internal/infra/claude/protocol.go`、`internal/infra/claude/process.go`
- Create: `internal/infra/claude/testdata/initialize.json`(手で縮めた返事。下の内容)
- Test: `internal/infra/claude/protocol_test.go`、`internal/infra/claude/process_test.go`

**Interfaces:**
- Consumes: `command.Command`(Task 1)
- Produces:
  - `session.Process` に `Commands() <-chan []command.Command` — 一覧が取れたら 1 回だけ流し、プロセスが終わったら閉じる(取れなければ何も流さずに閉じる)。容量 1 のチャネル。
  - `sessiontest.Process` に `EmitCommands(cmds []command.Command)`(流す)。`Close` で `Commands()` も閉じる。
  - `claude.EncodeInitialize() []byte` — `{"type":"control_request","request_id":"tsumugi-init","request":{"subtype":"initialize"}}` + 改行
  - `claude.ParseInitialize(raw []byte) ([]command.Command, bool)` — `type` が `control_response`、`response.request_id` が `tsumugi-init`、`response.subtype` が `success` のときだけ、`response.response.commands` の `name` / `description` / `argumentHint` を読む。`description` の末尾が `descriptionEnding` と同じならそれを落とす(` (user)` などが説明に付いてくるため)。名前が空の項目は捨てる。それ以外の行は `(nil, false)`。

`testdata/initialize.json`(1 行。実物の形から、名前を一般的なものに差し替えたもの):

```json
{"type":"control_response","response":{"subtype":"success","request_id":"tsumugi-init","response":{"commands":[{"name":"compact","description":"Clear conversation history but keep a summary in context","argumentHint":"<optional custom summarization instructions>","source":"builtin"},{"name":"review-skill","description":"Review the current change (user)","argumentHint":"","source":"user","descriptionEnding":" (user)"},{"name":"tsumugi:agent-rules","description":"エージェントの進め方 (plugin)","argumentHint":"","source":"plugin","descriptionEnding":" (plugin)"},{"name":"","description":"名前が空","argumentHint":"","source":"user"}],"models":[],"pid":1}}}
```

- [ ] **Step 1: 失敗するテストを書く**
  - `TestParseInitialize`: 上のファイルを読むと 3 件。`[{compact, "Clear conversation history but keep a summary in context", "<optional custom summarization instructions>"}, {review-skill, "Review the current change", ""}, {tsumugi:agent-rules, "エージェントの進め方", ""}]`。
  - `TestParseInitializeIgnoresOthers`: `request_id` が違う `control_response`、`subtype: "error"` の返事、`assistant` の行、壊れた JSON → どれも `ok == false`。
  - `TestEncodeInitialize`: 上の 1 行と一致する。
  - `TestParseLineIgnoresInitializeResponse`: `ParseLine` に上のファイルを渡すと記録は 0 件、エラー無し(タイムラインに載らない)。
  - `TestProcessSendsInitializeAndYieldsCommands`(`process_test.go` の偽の CLI の作りに合わせる): 偽の CLI が stdin の最初の行を受けて、それが `EncodeInitialize()` と同じなら上の返事を stdout に書いて終わる。`Commands()` から 3 件が届き、そのあとチャネルが閉じる。
  - `TestProcessCommandsClosesWithoutResponse`: 何も書かずに終わる偽の CLI で、`Commands()` は値を流さずに閉じる。
- [ ] **Step 2: 失敗を確かめる** — Run: `go test ./internal/infra/claude/` / Expected: FAIL(未定義)
- [ ] **Step 3: 実装する**
  - `process` に `commands chan []command.Command`(容量 1)を持たせる。`start` は `cmd.Start` の直後に `EncodeInitialize()` を stdin に書く(書けなければ起動のエラーにせず、ログに残して続ける)。
  - `readLines` は各行で先に `ParseInitialize` を試し、取れたら `commands` に送らずに置けるときだけ送る(`select` + `default`。2 回目以降は捨てる)。取れた行は `ParseLine` に回さない。
  - `run` の終わり(`events` を閉じるのと同じところ)で `commands` を閉じる。
  - `sessiontest.Process` に同じ形を足す。
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./internal/infra/claude/ ./internal/app/session/...` / Expected: PASS
- [ ] **Step 5: 本物の CLI で、フックが効いたままかを確かめる** — Run: `go test -tags record -run 'TestRecord/^hook-deny$' -v -timeout 10m ./internal/infra/claude/` / Expected: PASS(拒否の理由が届く)。録り直した `testdata/hook-deny.jsonl` に `control_response` の行が入るなら、利用者のスキル名や MCP の名前が残らないよう、録画の後始末(`record_test.go` の置き換え)でその行を落とす。`go test ./internal/infra/claude/` が通ることも確かめる。
- [ ] **Step 6: コミット** — `feat: 起動したエージェントから使えるコマンドの一覧を受け取る`

### Task 3: 最後の一覧をファイルに残す

**Files:**
- Modify: `internal/app/session/repository.go`(`CommandStore` を足す)
- Create: `internal/infra/filestore/commands.go`
- Modify: `internal/infra/filestore/store.go`(`func (s *Store) Commands() *CommandsRepository`)
- Modify: `internal/app/session/sessiontest/fake.go`(インメモリの `CommandStore`)
- Test: `internal/infra/filestore/commands_test.go`

**Interfaces:**
- Consumes: `command.Command`(Task 1)
- Produces:
  - `session.CommandStore` interface: `Last(ctx context.Context) ([]command.Command, error)`(ファイルが無ければ空、エラー無し)/ `SaveLast(ctx context.Context, cmds []command.Command) error`
  - `filestore.CommandsRepository`(`var _ session.CommandStore = (*CommandsRepository)(nil)`)。保存先は Store の dir の `commands.json`(`state.json` に入れない。180 件あまりの説明を、状態を書くたびに書き直さないため)。形は非公開の `commandRow{Name, Description, ArgumentHint}` の配列。書くときは一時ファイル → rename。
  - `sessiontest.NewCommandStore() *CommandStore`(`FailLast(err)` で `Last` を失敗させられる)

- [ ] **Step 1: 失敗するテストを書く**
  - `TestCommandsLastEmptyWhenMissing`: 新しい `t.TempDir()` で `Last` → `len == 0`、`!= nil`、err nil。
  - `TestCommandsSaveAndReload`: 2 件を `SaveLast` → 別の `Open` で開き直して `Last` が同じ 2 件。
  - `TestCommandsBrokenFile`: `commands.json` に `{` を書いて `Last` → エラーを返し、`errors.Is(err, domain.ErrNotFound)` は偽。
- [ ] **Step 2: 失敗を確かめる** — Run: `go test ./internal/infra/filestore/ -run Commands` / Expected: FAIL
- [ ] **Step 3: 実装する**(読み書きは Store の mutex で直列にする。壊れた行のエラーは `%v` で包む)
- [ ] **Step 4: 通ることを確かめる** — Run: `go test ./internal/infra/filestore/` / Expected: PASS
- [ ] **Step 5: コミット** — `feat: 最後に取れたコマンドの一覧をファイルに残す`

### Task 4: Manager がエージェントごとの一覧を持つ

**Files:**
- Modify: `internal/app/session/manager.go`
- Modify: `main.go`(`session.Deps` に `Commands: store.Commands()`)
- Modify: `.claude/rules/go-architecture.md`(Repository の表に `session.CommandStore` → `infra/filestore`(`Store.Commands()`)を足す)
- Test: `internal/app/session/manager_test.go`

**Interfaces:**
- Consumes: `Process.Commands()`(Task 2)、`session.CommandStore`(Task 3)、`command.Usable` / `command.Prefer`(Task 1)
- Produces:
  - `session.Deps` に `Commands CommandStore`
  - `func (m *Manager) Commands(ctx context.Context, id agent.ID) []command.Command` — `command.Prefer(自分の一覧, 最後の一覧)` を `command.Usable` に通して返す。`Last` の失敗は `slog.Warn` に残して空として扱う。エラーは返さない。

- [ ] **Step 1: 失敗するテストを書く**(`sessiontest` のフェイクで組む)
  - `TestCommandsFromOwnProcess`: Send で起動 → フェイクの `EmitCommands([compact, doctor])` → `Commands` が `[compact]` を返す(届くまで待つので、`Eventually` 相当の短いポーリングにする)。`CommandStore` に `[compact, doctor]` が保存されている。
  - `TestCommandsFallBackToLast`: 一度も起動していないエージェントで、`CommandStore` に `[review-skill]` があれば `[review-skill]`。
  - `TestCommandsKeepAfterStop`: 起動して一覧を受け取ったあと `Stop` しても、そのエージェントは自分の一覧を返す(別のエージェントがあとで別の一覧を保存しても、自分のものが優先)。
  - `TestCommandsEmptyWhenStoreBroken`: `FailLast` で `Last` が失敗 → 空(非 nil)。
  - `TestCommandsWatcherEndsWithoutList`: 起動してすぐ `Close`(一覧を流さない)→ 見張りの goroutine が終わる(`go test -race` で漏れ・競合が無い)。`Commands` は最後の一覧を返す。
- [ ] **Step 2: 失敗を確かめる** — Run: `go test ./internal/app/session/ -run Commands` / Expected: FAIL
- [ ] **Step 3: 実装する**
  - `entry` に `commands []command.Command`(`mu` で守る)を足す。
  - `ensureStarted` でプロセスを立てたあと、`go m.watchCommands(ctx, id, e, p)` を立てる。チャネルから 1 件受けたら `e.commands` に入れ、`d.Commands.SaveLast` を呼ぶ(失敗はログだけ)。チャネルが閉じたら終わる。
  - `main.go` で `Commands: store.Commands()` を渡す。
- [ ] **Step 4: 通ることを確かめる** — Run: `go test -race ./internal/app/session/... && go build ./...` / Expected: PASS
- [ ] **Step 5: rule を直す**(上の表の 1 行)
- [ ] **Step 6: コミット** — `feat: エージェントごとに使えるコマンドの一覧を持つ`

### Task 5: 画面との契約(desktop.Commands)

**Files:**
- Modify: `internal/desktop/service.go`、`internal/desktop/views.go`
- Regenerate: `frontend/bindings/`(`mise run gen`)
- Modify: `.claude/rules/desktop-api.md`(メソッドの説明を 1 行足す)
- Test: `internal/desktop/views_test.go`

**Interfaces:**
- Consumes: `Manager.Commands`(Task 4)
- Produces:
  - `type CommandView struct { Name string \`json:"name"\`; Description string \`json:"description"\`; ArgumentHint string \`json:"argumentHint"\` }`
  - `func (s *Service) Commands(agentID string) ([]CommandView, error)` — `agent.ParseID` の失敗だけをエラーにする。
  - `func commandViews(cmds []command.Command) []CommandView`(`views.go`。0 件でも `[]`)

- [ ] **Step 1: 失敗するテストを書く** — `TestCommandViewsEmptyIsNotNil`: `commandViews(nil)` が `[]CommandView{}`(JSON で `[]`)。1 件の変換で 3 項目が写る。
- [ ] **Step 2: 失敗を確かめる** — Run: `go test ./internal/desktop/` / Expected: FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: バインディングを作り直す** — Run: `mise run gen` / Expected: `frontend/bindings/` に `Commands` と `CommandView` が出る
- [ ] **Step 5: 通ることを確かめる** — Run: `mise run test && mise run lint` / Expected: PASS
- [ ] **Step 6: rule を直す** — `desktop-api.md` に「`Commands(agentID)` はそのエージェントで使えるスラッシュコマンドとスキル。自分の一覧が無ければ最後に取れた一覧、それも無ければ `[]`。ID の形が悪いときだけエラー」を足す。
- [ ] **Step 7: コミット**(生成物ごと)— `feat: 使えるコマンドの一覧を画面に渡す`

### Task 6: 画面の API と絞り込みの関数

**Files:**
- Modify: `frontend/src/api/client.ts`(`CommandView` を export、`Api.commands`)
- Modify: `frontend/src/testing/samples.ts`(`sampleCommands`)、`frontend/src/testing/fakeApi.ts`(既定は `sampleCommands`)
- Create: `frontend/src/features/conversation/slashCommands.ts`
- Test: `frontend/src/features/conversation/slashCommands.test.ts`

**Interfaces:**
- Consumes: bindings の `Service.Commands`(Task 5)
- Produces:
  - `Api.commands(agentId: string): Promise<CommandView[]>`(`null` は `[]` にそろえる。ほかの `list` と同じ包み方)
  - `sampleCommands: CommandView[]` — 少なくとも `compact`、`superpowers:brainstorming`、`superpowers:writing-plans`、`review`(説明に "brainstorm" を含む)、`natural-japanese`
  - `slashQuery(text: string): string | null` — 先頭が `/` で、空白(改行を含む)がまだ無ければ `/` の後ろを返す。それ以外は `null`
  - `matchCommands(commands: CommandView[], query: string): CommandView[]` — 大文字小文字を区別しない。並びは ①名前の先頭一致 ②名前の `:` の後ろの先頭一致 ③名前の途中の一致 ④説明の一致。同じ段の中は元の順。どれにも当たらないものは外す。`query` が空なら全部を元の順で返す。
  - `firstLine(description: string): string` — 説明の 1 行目

- [ ] **Step 1: 失敗するテストを書く**
  - `slashQuery`: `"/"` → `""`、`"/bra"` → `"bra"`、`"/bra x"` → `null`、`"/bra\n"` → `null`、`"a/b"` → `null`、`""` → `null`。
  - `matchCommands`: `"brain"` で `superpowers:brainstorming`(②)が `review`(④、説明に brainstorm)より前。`"wr"` で `superpowers:writing-plans`(②)。`"com"` で `compact`(①)が先頭。`"BRAIN"` でも同じ。`"zzz"` で `[]`。`""` で全件が元の順。
  - `firstLine("a\nb")` → `"a"`。
- [ ] **Step 2: 失敗を確かめる** — Run: `cd frontend && npx vitest run src/features/conversation/slashCommands.test.ts` / Expected: FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通ることを確かめる** — Run: 同上 / Expected: PASS。`mise run web-lint` も通る。
- [ ] **Step 5: コミット** — `feat: スラッシュ候補の絞り込みを用意する`

### Task 7: 入力欄に候補を出す

**Files:**
- Modify: `frontend/src/features/conversation/Composer.tsx`
- Create: `frontend/src/features/conversation/SlashSuggestions.tsx`(候補の一覧の見た目だけ。項目、選択中の位置、押されたときの関数を受ける)
- Modify: `frontend/src/features/conversation/Composer.stories.tsx`(候補が出ている状態)
- Modify: `.claude/rules/web-architecture.md`(クエリのキーに `["commands", agentId]` を足す。「候補を開くたびに取り直す」)
- Test: `frontend/src/features/conversation/Composer.test.tsx`

**Interfaces:**
- Consumes: `Api.commands`、`slashQuery`、`matchCommands`、`firstLine`(Task 6)
- Produces: なし(画面のみ)

振る舞い(spec のとおり):
- `slashQuery(text) !== null` で、Esc で閉じていなければ候補を開く。一覧は `useQuery({ queryKey: ["commands", agent.id], queryFn, enabled: 開いている, staleTime: 0 })`。取得中・失敗・0 件のときは何も出さない。
- 一覧は入力欄の上に重ねて出し、高さに上限を付けてスクロールする(件数の上限は付けない)。各行は `/名前`、引数のヒント(あれば、弱い色)、`firstLine(説明)`(1 行で省略)。
- 選択中の位置は先頭から始め、絞り込みが変わったら先頭に戻す。↑↓ で動かし、端で止める。選択中の行は見える位置までスクロールする。
- Enter か Tab で `/名前 ` を `onTextChange` に渡す(空白が入るので `slashQuery` が `null` になり、候補は自然に閉じる)。行をクリックしても同じ(`onMouseDown` で `preventDefault` してフォーカスを欄に残す)。
- Esc で閉じる。閉じたときの文を覚えておき、文が変わったら閉じた印を外す。
- 候補が出ているあいだの Enter は改行しない。⌘Enter は今のまま送信する。変換中(`isComposing` か keyCode 229)のキーは候補の操作に使わない。
- 読み上げ: 一覧は `role="listbox"`(名前「コマンドの候補」)、各行は `role="option"` と `aria-selected`。欄に `aria-controls` と `aria-activedescendant` を付ける(欄は textbox のまま。既存のテストの `getByRole("textbox", ...)` を変えない)。

- [ ] **Step 1: 失敗するテストを書く**(`fakeApi({ commands: async () => sampleCommands })` で描く)
  - `/` を打つと listbox「コマンドの候補」が出て、`sampleCommands` が全部並ぶ。
  - `/brain` と打つと先頭の option が `/superpowers:brainstorming`。Enter で欄が `"/superpowers:brainstorming "` になり、listbox が消える。
  - `/` → ↓ → Tab で 2 番目が入る。↑ を先頭で押しても先頭のまま。
  - option をクリックすると入る。
  - Esc で消え、もう 1 文字打つとまた出る。
  - `/zzz` で listbox が無く、Enter で改行が入る(`"/zzz\n"`)。
  - 文の途中の `/`(`"直して /bra"`)では出ない。
  - 変換中の Enter(`fireEvent.keyDown(textbox(), { key: "Enter", isComposing: true })` と `keyCode: 229`)では選ばない(欄の文は変わらない)。
  - `commands` が `failing` のとき、`/` を打っても listbox は出ず、通知も出ない。
  - 候補が出ているときの ⌘Enter は送信する(`send` が `"/bra"` で呼ばれる)。
- [ ] **Step 2: 失敗を確かめる** — Run: `cd frontend && npx vitest run src/features/conversation/Composer.test.tsx` / Expected: FAIL
- [ ] **Step 3: 実装する**(部品は `ui/` の色・トークンに合わせる。`web-ui.md` を読む)
- [ ] **Step 4: 通ることを確かめる** — Run: `mise run web-test && mise run web-lint` / Expected: PASS
- [ ] **Step 5: Story を足す** — `Composer.stories.tsx` に、`/su` と打った状態の Story。`mise run storybook` で崩れが無いことを見る。
- [ ] **Step 6: rule を直す**(クエリのキー)
- [ ] **Step 7: コミット** — `feat: 入力欄で / を打つとコマンドの候補を出す`

### Task 8: 実機で確かめる

- [ ] **Step 1:** `mise run test && mise run lint && mise run web-test && mise run web-lint` がすべて通る。
- [ ] **Step 2:** `mise run dev` で起動し、エージェントに 1 通送ってから `/` を打つと、自分のスキルが出る。`/doctor` などの 4 つは出ない。
- [ ] **Step 3:** アプリを閉じて開き直し、止まっているエージェントで `/` を打つと、最後の一覧が出る(`~/Library/Application Support/tsumugi/commands.json` がある)。
- [ ] **Step 4:** 日本語入力で `/` の後ろを変換して確定しても、候補が勝手に選ばれない。
