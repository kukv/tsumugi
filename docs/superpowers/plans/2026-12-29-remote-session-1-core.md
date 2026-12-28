# リモートセッション 1: コアの分離 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 見た目と動きを変えずに、窓を知らず、接続をいくつでも受けられるコアをバックエンドに切り出す(TSUMUGI-18)。

**Architecture:** 共有する `Service`(コアの操作)、接続ごとの `Connection`(見ている会話、通知、送り先)、手元の画面だけの `Desktop`(フォルダ選び、URL、ファイルを開く)に分ける。`composeCore(sys)` がコアを組み、今の `compose(host, sys)` はそれに手元の接続を 1 つ足すだけにする。

**Tech Stack:** TypeScript、Bun(`bun:test`)、Electrobun

**Spec:** `docs/superpowers/specs/2026-12-29-remote-session-design.md`(4 節、9 節)

## Global Constraints

- 画面との契約(`backend/src/rpc/`)と `frontend/` は変えない。ログ、エラーの文、起動と終了の順も変えない。
- 依存は `main → app ← infra`。`electrobun` を読むのは `main/electrobun.ts` と `main/index.ts` だけ。
- 通信、認証、許す操作の一覧、Linux の対応、画面なしの入口は、この計画に入れない(使う段で足す)。
- ほかの担当と並走する(`2026-12-29-remote-session-slices.md`)。触ってよいのは担当 A のファイルだけ。`docs/design.md` に要る変更は、報告に書いてリードに渡す。
- PR は 1 本にまとめ、Task ごとにコミットを分ける。PR を作るのは Task 4 のあと。
- 今あるテストの確かめは消さない。移すときは、期待する値をそのまま残す。
- テストは `cd backend && bun test`(手元のサンドボックスでは `hutch` が動かない)。型検査と lint は `mise run typecheck`・`mise run lint` で、流せなければ CI で確かめる。変更前は 2078 pass、12 skip。

## Review Focus

1. 片方の接続を閉じても、もう片方にイベントと通知が届き続ける。→ Task 2
2. 片方の画面で見ている会話の確認も、もう片方の接続では通知される。→ Task 2
3. イベントを配っている途中で接続が閉じても、残りの接続に抜けも重なりも無く届く。→ Task 2
4. 片方の見張りの終わりが詰まっても、ほかの接続は閉じられ、アプリは終わる。→ Task 2
5. つながっている画面が 1 つも無くても、エージェントは動き、イベントの発行で落ちない。→ Task 3

## ファイルの分け方

| ファイル | 受け持つこと |
|---|---|
| `main/desktop.ts`(新) | `Desktop` と `desktopHandlers`。手元の画面でだけできる 3 つの操作 |
| `main/connection.ts`(新) | `Connection`。接続 1 つ分の状態と受け手 |
| `main/core.ts`(新) | `composeCore`、`System`、`realSystem`、起動の警告とソロの移行 |
| `main/compose.ts` | `Host` と `compose`。コアに手元の画面をつなぐ |
| `main/service.ts` | コアの操作だけ。接続ごとの状態を持たない |
| `main/rpc.ts` | `coreHandlers` と、どの受け手も使う `wrapper` |
| `app/events.ts` | `Publishers` を、発行先を足し引きできるようにする |

---

### Task 1(スライス 1-1): 手元の画面だけの操作を分ける

**Files:**
- Create: `backend/src/main/desktop.ts`、`backend/src/main/desktop.test.ts`
- Modify: `backend/src/main/rpc.ts`、`service.ts`、`compose.ts`
- Test: `backend/src/main/rpc.test.ts`、`service.test.ts`、`helpers.test.ts`

**Interfaces:**
- Produces(`rpc.ts`):
  - `type DesktopRequest = "pickFolder" | "openUrl" | "openPolicy"`
  - `type CoreHandlers = Omit<Handlers, DesktopRequest>`、`type DesktopHandlers = Pick<Handlers, DesktopRequest>`
  - `wrapper(marshal: (e: unknown) => Promise<ApiErrorBody>, closing?: () => boolean): <P, T>(fn: (params: P) => T | Promise<T>) => (params: P) => Promise<Result<T>>`
  - `coreHandlers(service: Service, marshal, closing?): CoreHandlers`(今の `handlers` を置き換える)
- Produces(`desktop.ts`):
  - `type Deps`(どれも `readonly` の関数): `preparePolicy(name: workspace.Name): Promise<fspath.Abs>`、`pickFolder(): Promise<string[]>`、`openExternal(url: string): boolean`、`openPath(path: string): boolean`
  - `class Desktop { constructor(d: Deps); pickFolder(): Promise<string>; openUrl(url: string): Promise<void>; openPolicy(name: string): Promise<void> }`
  - `desktopHandlers(desktop: Desktop, marshal, closing?): DesktopHandlers`

- [ ] **Step 1: テストを移す**

`service.test.ts` の `openPolicy`・`PickFolder`・`OpenUrl` の 3 つの `describe` を `desktop.test.ts` へ移す。相手を `Desktop` に変え、期待する値は変えない。`helpers.test.ts` の `Env` に `desktop: Desktop` を足し、`preparePolicy` には `workspaces.preparePolicy` を渡す。`picked`・`opened`・`openedPaths` は `desktop` の偽物につなぐ。

- [ ] **Step 2: 結線の表を、分けた受け手で確かめる**

`rpc.test.ts` の表 `wiring` は 1 つのまま残す。偽の Proxy を `Service` と `Desktop` の両方として渡し、合わせたものを引く。

```ts
const h = { ...coreHandlers(service, marshal), ...desktopHandlers(desktop, marshal) };
expect(Object.keys(h).toSorted()).toEqual(Object.keys(wiring).toSorted());
```

`pickFolder` で文字列が投げられたときの確かめは `desktopHandlers` で行う。`desktopHandlers` も、`closing` が真なら `conflict`「アプリを終了しています」で断り、`openExternal` を呼ばないことを `desktop.test.ts` に足す。

- [ ] **Step 3: 落ちることを確かめる**

Run: `cd backend && bun test src/main/desktop.test.ts src/main/rpc.test.ts`
Expected: FAIL(`./desktop` が無い)

- [ ] **Step 4: 実装する**

`Service` から 3 つのメソッドと `Deps` の `pickFolder`・`openExternal`・`openPath`、使わなくなる `openableProtocols` を、コメントごと `desktop.ts` へ移す。`compose.ts` は両方の受け手を合わせて `Composed.handlers` にする。

- [ ] **Step 5: 全体が通ることを確かめる**

Run: `cd backend && bun test && bunx oxfmt --check`
Expected: 0 fail

- [ ] **Step 6: コミットする**

`refactor: 手元の画面だけでできる操作を、コアの操作から分ける`

---

### Task 2(スライス 1-2): 接続ごとの状態を分ける

**Files:**
- Create: `backend/src/main/connection.ts`、`backend/src/main/connection.test.ts`、`backend/src/app/events.test.ts`
- Modify: `backend/src/app/events.ts`、`backend/src/main/{rpc,service,compose,shutdown}.ts`
- Modify: `.claude/rules/backend-architecture.md`(「終わり方」)
- Test: `backend/src/main/{rpc,service,shutdown,compose,helpers}.test.ts`

**Interfaces:**
- Consumes: Task 1 の `CoreHandlers`、`coreHandlers`、`wrapper`
- Produces(`app/events.ts`): `Publishers` に `add(p: Publisher): () => void`。返した関数で外す(2 度目は何もしない)。コンストラクタの引数は省けるようにする
- Produces(`rpc.ts`): `type SharedHandlers = Omit<CoreHandlers, "setViewing">`。`coreHandlers` は `SharedHandlers` を返す
- Produces(`connection.ts`):
  - `type Client = { readonly send: Send; readonly focused: () => boolean; readonly notifier: attention.Notifier; readonly badge: attention.Badge }`
  - `type Deps = { readonly client: Client; readonly tasks: attention.Tasks; readonly events: Publishers; readonly shared: SharedHandlers; readonly marshal: (e: unknown) => Promise<ApiErrorBody>; readonly closing: () => boolean; readonly closeTimeoutMs?: number }`
  - `class Connection { constructor(d: Deps); readonly handlers: CoreHandlers; start(): void; close(): Promise<void> }`
- Produces(`shutdown.ts`): `Steps` は `stopAll(): Promise<void>`、`closeConnections(): Promise<void>`、`killAll(): void`(どれも `readonly` の関数)

`Connection` の決まり:
- 作ったときに、自分の `Publisher`、`Watcher` の順で `events` に足す。`start` で送り先を結んでから見張りを始める。`start` の前のイベントは、今と同じく画面へ送らない。
- `close` は、見張りを閉じる → 送り先を外す → `events` から外す、の順。見張りが投げても残りを流す。何度呼んでも 1 回だけ片づける。
- `setViewing` は、今の `Service` の処理を移す(`""` なら見ている会話なし、壊れた ID は `validation`)。

- [ ] **Step 1: `Publishers` のテストを書く**

```ts
test("足した発行先に、足した順で届く。外したものには届かない", ...)
// a, b を足す → e1 → a を外す → e2: 記録は ["a:e1", "b:e1", "b:e2"]
test("配っている途中で外れても、残りには 1 回ずつ届く", ...)
// a は publish の中で自分を外す。e1 → ["a:e1", "b:e1"]、e2 → ["b:e2"]
```

実装は、配る前に一覧の写しを取る。

- [ ] **Step 2: `Connection` のテストを書く**

`attentiontest` の偽物で接続を 2 つ(`a`、`b`)作り、同じ `events` につなぐ。

```ts
test("イベントは両方の画面に届く", ...)
// a.sent と b.sent がどちらも [{ name: "taskChanged", payload: { taskId } }]
test("見ている会話の確認は、見ている接続でだけ通知しない", ...)
// 両方 focused: true、a だけ setViewing(agent)。a は SetCount(1) だけ、b は SetCount(1) と Notify
test("片方を閉じても、もう片方には届き続ける", ...)
// a.close() のあと、a.sent は増えず、b.sent と b の通知は増える
test("start の前のイベントは画面に送らない", ...)
test("close は 2 度呼んでも 1 回だけ片づける", ...)
test("setViewing の壊れた ID は validation で返し、見ている会話を変えない", ...)
```

`service.test.ts` の「setViewing は見ている会話を通知から外す」は、`Connection` の受け手を通す形で `connection.test.ts` へ移し、期待する値(`["r3"]`)は変えない。

- [ ] **Step 3: 終わり方のテストを直す**

`shutdown.test.ts` の順の期待を `["stopAll:start", "stopAll:end", "closeConnections"]` にする。ほかの確かめ(1 回だけ、上限、`killAll`、1 つが投げても残りを流す)は残す。`compose.test.ts` の「終えたあとは送らない」も今のまま残す。`connection.test.ts` に次を足す。

```ts
test("close は、見張りを閉じてから送り先を外す", ...)
test("片方の見張りが詰まっても、もう片方は閉じられる", ...)
// a の badge.block を決めないまま両方を close し、b の close が先に終わる
```

- [ ] **Step 4: 落ちることを確かめる**

Run: `cd backend && bun test src/app/events.test.ts src/main/connection.test.ts src/main/shutdown.test.ts`
Expected: FAIL(`add` と `./connection` が無い)

- [ ] **Step 5: 実装する**

- `Service` から `setViewing`、`attention`、`noAgent` を外す。
- `compose.ts` は `events = new Publishers()` を 1 つ作り、`Manager` と `TaskService` の両方に渡す(今の `TaskService` は画面の送り先だけに発行しているが、`TaskChanged` は見張りが読み飛ばすので動きは変わらない)。手元の画面を `Connection` として 1 つ作る。
- `Composed.publisher` の型を `app.Publisher` にし、`events` を返す。
- `closeConnections` は `Promise.allSettled` で全部の接続を並べて閉じ、失敗をログに残す。

- [ ] **Step 6: 全体が通ることを確かめる**

Run: `cd backend && bun test && bunx oxfmt --check`
Expected: 0 fail

- [ ] **Step 7: 決まりを直し、コミットする**

`backend-architecture.md` の片づけの順を「`stopAll` → 接続を全部閉じる(それぞれ、見張り → 送り先)」にする。

`refactor: 見ている会話と通知とイベントの送り先を、接続ごとに持つ`

---

### Task 3(スライス 1-3): 窓なしで組み立てられるコアを分ける

**Files:**
- Create: `backend/src/main/core.ts`、`backend/src/main/core.test.ts`
- Modify: `backend/src/main/{compose,index}.ts`、`backend/src/layers.test.ts`
- Modify: `.claude/rules/backend-architecture.md`(「配線」)
- Test: `backend/src/main/{compose,helpers}.test.ts`

**Interfaces:**
- Consumes: Task 2 の `Client`、`Connection`、`Publishers`
- Produces(`core.ts`):
  - `System`、`realSystem()`、`migrateSolo(...)`、`unreadableWarnings(...)`(`compose.ts` から、形を変えずに移す)
  - `type Core = { readonly sessions: Manager; readonly publisher: app.Publisher; readonly refreshed: Promise<void>; readonly shutdown: Shutdown; readonly marshal: (e: unknown) => Promise<ApiErrorBody>; readonly preparePolicy: (name: workspace.Name) => Promise<fspath.Abs>; connect(client: Client): Connection }`
  - `composeCore(sys: System): Promise<Core>`
- `compose(host: Host, sys: System): Promise<Composed>` と `Composed` の形は変えない

- [ ] **Step 1: コアのテストを書く**

`compose.test.ts` の `fakeSystem` を `helpers.test.ts` へ移して両方で使う。`migrateSolo` と `unreadableWarnings` の `describe` は `core.test.ts` へ移す。`core.test.ts` に次を足す(`Host` は作らない)。

```ts
test("画面が 1 つもつながっていなくても、エージェントが動く", ...)
// 接続を閉じたあと、core.sessions で送る。cli.starts() が 1 件になり、発行で投げない
test("あとからつないだ接続でも、同じタスクが見える", ...)
// connect を 2 回。両方の handlers.tree(undefined) が同じ値
test("終えると、つながっている接続を全部閉じ、どの受け手も conflict で断る", ...)
// shutdown.run() のあと、両方の tree が { code: "conflict", message: "アプリを終了しています" }
```

- [ ] **Step 2: コアが窓を知らないことを確かめるテストを書く**

`layers.test.ts` に足す。`main/core.ts` から始めて `main/` の中の import(型だけのものも含む)をたどり、着いてはいけないファイルを確かめる。

```ts
test("コアは手元の画面のファイルを読まない", () => {
  const reached = reachableInMain("main/core.ts");
  expect(reached).toContain("main/service.ts"); // たどれていることの確かめ
  for (const f of ["compose", "desktop", "electrobun", "index", "menu", "notifier", "window"]) {
    expect(reached).not.toContain(`main/${f}.ts`);
  }
});
```

- [ ] **Step 3: 落ちることを確かめる**

Run: `cd backend && bun test src/main/core.test.ts src/layers.test.ts`
Expected: FAIL(`./core` が無い)

- [ ] **Step 4: 実装する**

`compose.ts` のうち、`Host` に触れないものを `core.ts` へ移す。起動の順は変えない(`compose.test.ts` の「決まった順に始め…」が確かめる)。

残る `compose` がすること:
1. `composeCore(sys)` を呼ぶ。
2. `Notifier` と `DockBadge` を作り、`connect` に渡す。
3. `Desktop` を作り、`desktopHandlers` と接続の `handlers` を合わせる。
4. `start` で、`Notifier.start()` と接続の `start()` を呼ぶ。

`index.ts` は `realSystem` の import 元だけを変える。

- [ ] **Step 5: 全体が通ることを確かめる**

Run: `cd backend && bun test && bunx oxfmt --check`
Expected: 0 fail

- [ ] **Step 6: 決まりを直し、コミットする**

`backend-architecture.md`: 配線は `main/core.ts`(コア)と `main/compose.ts`(手元の画面)の 2 つにする。「コアは手元の画面のファイルを読まない」を足す。

`refactor: 窓なしで組み立てられるコアを、アプリの組み立てから分ける`

---

### Task 4: あとからつないだ接続に、すでにある返事待ちを渡す

今の画面は起動のときにつながるので、つなぐ前からの返事待ちは無い。あとからつなぐ接続では、件数にだけ入れ、通知は出さない(設計書 7 節)。

**Files:**
- Create: `backend/src/app/attention/pending.ts`、`backend/src/app/attention/pending.test.ts`
- Modify: `backend/src/app/attention/watcher.ts`、`backend/src/main/{connection,core}.ts`
- Test: `backend/src/app/attention/watcher.test.ts`、`backend/src/main/core.test.ts`

**Interfaces:**
- Produces(`pending.ts`): `type Ask`(`watcher.ts` から移す)、`class Pending implements Publisher { publish(e: Event): void; list(): readonly Ask[] }`。返事待ちを足し引きする決まりは `Watcher` の今のもの(同じ確認は 1 つ、答えか停止で外す)を移し、`Watcher` もこれを使う
- Produces(`watcher.ts`): `Deps` に `readonly waiting?: readonly Ask[]`。始めから件数に入れ、扱い終えたことにする
- `composeCore` は `Pending` を 1 つ持ち、`connect` のたびに `list()` を渡す

- [ ] **Step 1: テストを書く**

```ts
test("つなぐ前からの返事待ちは、件数にだけ入れて通知しない", ...)
// waiting に r1。start のあと [SetCount(1)] だけ。r2 が来たら SetCount(2) と Notify(r2)
test("つなぐ前からの返事待ちに答えると件数が減り、通知は消しにいかない", ...)
// [SetCount(1), SetCount(0)]。Withdraw は無い
```

`core.test.ts` には「確認が 1 件待っているところへ 2 つ目をつなぐと、2 つ目のバッジは 1、通知は 0 件」を足す。

- [ ] **Step 2: 落ちることを確かめる**

Run: `cd backend && bun test src/app/attention src/main/core.test.ts`
Expected: FAIL(`waiting` と `./pending` が無い)

- [ ] **Step 3: 実装し、全体が通ることを確かめる**

Run: `cd backend && bun test && bunx oxfmt --check`
Expected: 0 fail

- [ ] **Step 4: コミットして PR を作る**

`feat: あとからつないだ接続に、すでにある返事待ちの件数を渡す`

- [ ] **Step 5: 実機で確かめる**

CI の E2E(macOS と Windows)が通ること。E2E で通らない次のものは、利用者の macOS で手で確かめる: 通知が出る、押すとその会話が開く、バッジの件数、フォルダ選び、PR のリンク、「方針を開く」、⌘Q で終わり claude が残らない。
