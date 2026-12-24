# 段階 6: 画面との契約と入口を TS に移す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go の `internal/desktop` と `main.go` を `backend/src/rpc/`(画面との契約の型)と `backend/src/main/`(画面向けの値、エラーの変換、起動の決まり、通知と Dock、入口)に移し、`frontend/` に Electrobun 用の `Api`・イベント・窓の実装を足す。段階 6 を終えると、`mise run ts:dev` の窓で Go 版と同じ操作が一通りできる。

**Architecture:** 契約の正本は `backend/src/rpc/` の型だけのファイルにする。中身は Electrobun の `RPCSchema` の形の要求・メッセージと、Go の `views.go` と同じ形の画面向けの型。何も import しないので、`frontend/` が `import type` でそのまま読める。

Electrobun の RPC は投げた例外の `message` しか運ばず、要求の上限も既定で 1 秒しかない。そのため、要求はどれも結果の型(`{ ok: true, value } | { ok: false, error: ApiErrorBody }`)で返し、上限は両側とも外す。

`main/` は次の 2 つに分ける。
- **Electrobun に触れる薄い部分:** `main/electrobun.ts` と `main/index.ts`。
- **テストできる部分:** Go の `internal/desktop` の訳。Electrobun の機能は小さな interface で受ける。

画面は `AppProviders` の差し込み口に Electrobun 用の実装を渡し、Wails の実装は段階 8 まで残す。

**Tech Stack:** TypeScript 5.9、`bun:test`、Electrobun 2.0.8(Hutch の devkit)、React + Vitest(`frontend/`)

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`(4 節の段階 6、5.4〜5.6 節)

## Global Constraints

- Go のコード(`internal/`、`main.go`)と `frontend/bindings/` には触れない。Wails 版の画面のビルド・テスト・lint(`npm run build`・`npm test`・`npm run lint`)は、Hutch の無い CI の `web` ジョブで今のまま通る。
- 依存を足さない(`backend/` も `frontend/` も)。
- サブエージェントは、アプリを起動しない(`mise run ts:dev`、`hutch run dev`、`go run` は流さない。`mise run ts:build` は流してよい)。テストで本物の `claude` を起動しない。利用者の dotfiles・`~/.claude/`・アプリのデータの置き場所(Go 版の `~/Library/Application Support/tsumugi` と TS 版の `~/Library/Application Support/dev.kukv.tsumugi`)を読み書きしない。
- 層:
  - `rpc/` は何も import しない。型と定数だけを置く。
  - `main/` は `app`・`infra`・`domain`・`rpc` を指してよい。`electrobun` を import するのは `main/electrobun.ts` と `main/index.ts` だけ。
  - `frontend/` が `backend/` から読んでよいのは `backend/src/rpc/` の型だけ(`import type`)。
  - これらは `layers.test.ts` に足して確かめる。
- 状態の置き場所は、段階 3 の `infra/config`(`~/Library/Application Support/dev.kukv.tsumugi`、Windows は `%APPDATA%\dev.kukv.tsumugi`)のまま変えない。`Utils.paths.userData` は使わない。
- 決まりは `.claude/rules/ts-domain.md`・`ts-infra.md`・`ts-app.md` に従う。Go のテストの訳し方と、`describe("TestXxx")` を Go のテスト関数と一対一にすることも含む。`main/` の書き方は T6 で `.claude/rules/ts-main.md` に書く。画面の決まりは `web-architecture.md` と `desktop-api.md` に従い、変えた所は T7 で直す。
- エラーの変換(Go の `MarshalError`)は、`cause` と `AggregateError.errors` を深さ優先でたどって種類を見る(Go の `errors.As`・`errors.Is`)。`NeedBaseError`・`FetchFailedError` は `ConflictError` より先に見る。画面に出す文は Go と同じにする: 見つからないときは「見つかりません」、予期しないときは「予期しないエラーが起きました」。予期しないエラーの原因はログだけに出す。
- Electrobun の RPC:
  - 要求の上限(`maxRequestTime`)は bun の側も webview の側も `Infinity` にする。Go の Wails には上限が無かった。
  - 要求の受け手は投げない。何が投げられても結果の型で返す。`Error` でない値も `internal` にする。
- 画面向けの型は Go の `views.go` と同じ JSON の名前と形にする。一覧は必ず配列(`null` にしない)。`input` は JSON の文字列(`JSON.stringify`)。`at` は `Date.prototype.toISOString()`。
- 各タスクの報告に、Go のテスト関数と TS の `describe` の対応表を入れる。訳さないものは名前と理由を挙げる。

## Review Focus

1. 1 秒を超える要求は、途中で切れずに結果が返る。たとえば、元にするブランチの取得を待つタスクの作成、push を待つ PR の作成、開いたままのフォルダ選びのダイアログ(T1 の型の定数、T4 の受け手、T7 の画面の側。両側の `maxRequestTime` が `Infinity` であることをテストで固定する)。
2. タスクの作成が `need_base` で断られたら、画面に `code`・`repo`・`repoPath`・`candidates` が届く。受け手の中で `Error` でない値(文字列など)が投げられても、画面は時間切れを待たず、すぐ `internal` を受け取る(T4)。
3. エージェントが動いている・起動している途中でアプリを終えると、claude がすべて止まってからアプリが終わる。2 回目の終了の操作で片づけが二重に走らない。片づけが詰まっても、上限の時間で終わる(T6)。
4. 次の場合も、見張りは動き続け、バッジは減る(T5)。
   - 形の壊れた通知のクリック(データが無い、ID が不正)は無視する。
   - 通知を出す処理が投げたら(署名の無い開発中のアプリ、許可が無い)、ログに残すだけにする。
5. 窓や webview ができる前・閉じたあとに出たイベントは、例外にならずに捨てられる(ログに残す)。イベントの送り先が投げても、発行した側(Manager の mu の中の publish)には漏れない(T5)。

---

### Task 1: 画面との契約の型

**Files:**
- Create: `backend/src/rpc/views.ts`(Go の `views.go` の型をすべて写す。`AgentView`・`TaskView`・`WorkspaceView`・`WorkspaceClosedView`・`ToolView`・`OptionView`・`QuestionView`・`ItemView`・`CommandView`・`AnswerInput`・`BlockerView`・`ChangesView`・`PullRequestView`・`SettingsView`・`LocationsInput`・`LocationView`・`RepoOptionView`・`CreateTaskInput`・`PromoteTaskInput`・`PromoteResultView`・`RepoInput`)
- Create: `backend/src/rpc/schema.ts`(下の Interfaces)
- Modify: `backend/src/layers.test.ts`(`rpc` は何も import しない。`electrobun` は `main/electrobun.ts` と `main/index.ts` だけ)
- Create: `frontend/src/api/contract.ts`(型の等しさの確かめ。`client.ts` の画面向けの型と `backend/src/rpc/views.ts` の型が、両向きに等しい(`Equal<A, B>`)。`tsc` が落ちれば食い違い。Wails の bindings を使う `client.ts` と、Electrobun の契約がずれないようにするため)

**Interfaces:**
- Produces:
  - `ApiErrorBody`: `{ code: "validation" | "not_found" | "conflict" | "need_base" | "fetch_failed" | "internal"; message: string; repo?; repoPath?; candidates?; repos?; reasons? }`。形は `frontend/src/api/client.ts` の `ApiError` の項目と同じ。
  - `Result<T> = { ok: true; value: T } | { ok: false; error: ApiErrorBody }`。
  - `TsumugiRPC`:
    - `bun.requests` は、`frontend` の `Api` のメソッド 1 つにつき 1 つ置き、名前も同じにする(`tree`・`warnings`・…・`pickFolder`・`openUrl`)。`params` は引数をまとめたもので、引数が無ければ `undefined`。`response` は `Result<戻り値>`。
    - `webview.messages` は、`agentEvent {agentId, kind}`・`agentStatus {agentId, status}`・`taskChanged {taskId}`・`attentionOpen {taskId, agentId, requestId}`・`windowFrame {fullscreen}`。
  - `maxRequestTime = Infinity`(両側が使う定数)。

- [ ] Step 1: `layers.test.ts` に rpc と electrobun の決まりを足し、`contract.ts` を書いて、落ちることを確かめる(Run: `mise run ts:test` と `cd frontend && npx tsc --noEmit` / Expected: FAIL)
- [ ] Step 2: 型を書く
- [ ] Step 3: Run: `mise run ts:test && mise run ts:typecheck && cd frontend && npm run build && npm test && npm run lint` / Expected: PASS
- [ ] Step 4: Commit(`feat: TS 版に画面との契約の型を足す`)

---

### Task 2: 画面向けの値とエラーの変換

**Files:**
- Create: `backend/src/main/views.ts` とテスト(Go の `views.go` の変換。`treeView`・`taskView`・`itemViews`・`commandViews`・`questionViews`・`answerMap`・`blockerViews`・`repoOptionViews`・`changesView`・`pullRequestView`)
- Create: `backend/src/main/errors.ts` とテスト(Go の `errors.go`。`marshalError(e, roots): ApiErrorBody`、`errorMarshaler(settings)`)
- Modify: `backend/src/domain/errors.ts` とテスト(`findError<T>(e: unknown, cls: new (...a: never[]) => T): Maybe<T>`。`cause` と `AggregateError.errors` を深さ優先でたどり、たどったものは覚えて輪で止まる)。`backend/src/app/session/errors.ts` の `isQueued` も、これを使って書き直す(振る舞いは変えない)

**訳す Go のテスト:** `internal/desktop/views_test.go`(13)と `errors_test.go`(6)の全部。

**Interfaces:**
- Consumes: T1 の型、段階 5 の `NeedBaseError`・`FetchFailedError`(`app/task`)、`domain/errors.ts` の 3 つのエラー。
- Produces: 上の関数。`marshalError` は投げない。

- [ ] Step 1: Go のテストを訳し、`findError` のテストを書く。テストの場合は、束ねたエラーの中の `NeedBaseError`、`cause` で包んだ `ValidationError`、輪、無い場合。落ちることを確かめる
- [ ] Step 2: 実装する
- [ ] Step 3: Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS
- [ ] Step 4: Commit(`feat: TS 版に画面向けの値とエラーの変換を足す`)

---

### Task 3: エージェントの起動の決まり

**Files:**
- Create: `backend/src/main/spec.ts` とテスト(Go の `spec.go`。`spec(t, a, deps): StartOptions`)

**中身:**
- 役割の指示(`rolePrompt`・`orchestratorPrompt`)と、オーケストレーターの許可リスト・拒否リスト(`git -C <worktree の名前>` を含む)は、Go と同じ文にする。
- Go から変えるところ:
  - 環境変数の `WS_*` と `TSUMUGI_BIN` は渡さない。同梱のスキルは使っていない。道具とガードはアプリの中で動く。
  - 許可リストに ws の道具の名前を入れない。段階 5 の T6 で、`tools` を渡されたアダプターが自分で足すようにした。
  - `tools` は `wsTools(role, a.id, handlers)` にする。
  - `guard` は、エージェントなら `{ worktree, taskDir }`、オーケストレーターなら無し。
  - `pluginDir` は状態の置き場所の `claude-plugin`。

**訳す Go のテスト:** `internal/desktop/spec_test.go`(6)の全部。

**Interfaces:**
- Consumes: `app/session/cli.ts` の `StartOptions`、`app/orchestration/tools.ts` の `wsTools`・`WsHandlers`。
- Produces: `spec(t: Task, a: Agent, d: { pluginDir: Abs; handlers: () => WsHandlers }): StartOptions`。`handlers` を関数で受けるのは、Manager → spec → orchestration → Manager の循環を、起動のときに遅れて結ぶため。

- [ ] Step 1〜4: T2 と同じ流れ(Commit: `feat: TS 版にエージェントの起動の決まりを足す`)

---

### Task 4: 画面の要求を受けるサービス

**Files:**
- Create: `backend/src/main/service.ts` とテスト(Go の `service.go` の `Service`。メソッドは Go の 26 個を camelCase にしたもの。`serviceShutdown` は T6 の `shutdown.ts` に移すので置かない)
  - `pickFolder` と `openUrl` は、Electrobun に触れる関数を `Deps` で受ける(`pickFolder: () => Promise<string[]>`、`openExternal: (url) => boolean`)。
  - `openUrl` が通すのは `http:` と `https:` だけで、ほかは `ValidationError`。
- Create: `backend/src/main/rpc.ts` とテスト(`handlers(service, marshal): TsumugiRPC の bun の requests の受け手`)
  - 受け手はどれも `Result` を返す。何が投げられても投げ返さない。
  - 失敗は `marshal` で `ApiErrorBody` にする。

**訳す Go のテスト:** `internal/desktop/service_test.go`(20)と `settings_test.go`(1)の全部。`TestServiceShutdownClosesSocketFirst` は、ソケットが無くなったので、訳さないか T6 の片づけの順のテストに読み替えるかを報告に書く。

**足すテスト(Review Focus 2):** `rpc.ts` の受け手について確かめる。
- `need_base` を投げると `{ ok: false, error: { code: "need_base", repo, repoPath, candidates } }` を返す。
- 文字列を投げると `internal` を返す。
- 受け手の数が `TsumugiRPC` の要求の数と同じ。

**Interfaces:**
- Consumes: 段階 5 の app のサービス(`workspace`・`task`・`session.Manager`・`orchestration`・`outcome`・`settings`・`attention.Watcher`)、`reposcan.count`、T2・T3。
- Produces: `class Service`、`handlers(...)`。

- [ ] Step 1〜4: T2 と同じ流れ(Commit: `feat: TS 版に画面の要求を受けるサービスを足す`)

---

### Task 5: イベントの送り出し、通知、Dock のバッジ

**Files:**
- Create: `backend/src/main/publisher.ts` とテスト(Go の `publisher.go`。`app` の `Event` を T1 のメッセージに写して送る)
  - 送り先(`send: (name, payload) => void`)は後から結ぶ。結ぶ前と、送り先が投げたときは、捨ててログに残す。
  - 発行した側には投げ返さない。
  - Go の溜める列(1024)と閉じる上限は、Electrobun の `send` が待たないなら要らない。要るかどうかを確かめ、報告に書く。
- Create: `backend/src/main/notifier.ts` とテスト(Go の `notifier.go`。`attention` の `Notifier` と `Badge` を満たす)
  - Electrobun に触れる部分は interface で受ける: `showNotification`・`onNotificationClick`・`setBadge`。
  - 通知の ID は `agentId/requestId`。データは `{ taskId, agentId, requestId }`。
  - クリックのデータは Go の `parseRequestData` と同じく確かめ、不正なら無視する。
  - `withdraw` は何もしない(Electrobun に消す API が無い。spec 5.5 節)。
  - 通知を出す処理が投げたら、ログに残して進む。
  - バッジは 0 なら `""`、それ以外は件数。
  - Electrobun には許可を求める API が無いので、起動時にログに残すだけにする。

**訳す Go のテスト:** `publisher_test.go`(4)と `notifier_test.go`(5)。待つ列・許可を求める処理・すべて消す処理のように、Electrobun に無いものに当たるテストは、訳さない理由を報告に書く。

**足すテスト(Review Focus 4・5):**
- 形の壊れたクリック(データが無い、ID が不正)を無視する。
- `showNotification` が投げても `notify` は解決し、バッジは更新する。
- 送り先を結ぶ前のイベントを捨てる。
- 送り先が投げても `publish` は投げない。

- [ ] Step 1〜4: T2 と同じ流れ(Commit: `feat: TS 版にイベントの送り出しと通知と Dock のバッジを足す`)

---

### Task 6: 入口(起動、ログ、終了)

**Files:**
- Create: `backend/src/main/log.ts` とテスト
  - `console` を標準エラーとログのファイル(`infra/logfile`)の両方に流す(段階 3 の申し送り)。
  - 捕まえ損ねた例外と rejection もログに残す。
- Create: `backend/src/main/shutdown.ts` とテスト(終わり方)
  - 片づけの順は、`stopAll` → 見張りの `close` → 送り先を外す。
  - 二重に走らせない。
  - 片づけ全体に上限(10 秒)を付ける。
  - Electrobun の `before-quit` は待てないので、1 回目は止めて片づけを走らせ、終わったら印を立てて改めて終える。この形を、偽の `events` と `quit` でテストする。
- Create: `backend/src/main/compose.ts` とテスト(Go の `main.go` の組み立て)
  - 起動の順は Go と同じにする。
    1. ログ
    2. `shellenv.importEnv`
    3. `config.appSupportDir`
    4. `filestore.open`
    5. 設定
    6. 送り出し
    7. 通知とバッジ
    8. 見張り
    9. Manager(`spec` は T3 を遅れて結ぶ)
    10. ワークスペース
    11. タスク
    12. オーケストレーション
    13. `importOnce`
    14. 起動時の警告
        - `plugin.install`
        - `checkVersion`。上限は 10 秒
    15. コマンドの一覧の取り直し。投げっぱなしで、上限は 30 秒
    16. サービス
  - Electrobun に触れるものは引数の interface で受ける。テストでは、一時ディレクトリの状態と偽のアダプターで組み立てる。そのうえで次を確かめる。
    - `tree` が空の一覧を返す。
    - 起動時の警告が `warnings` に出る。
    - 終えると `stopAll` が呼ばれる。
  - Go の `main.go:48-78` の型の確かめに当たるものを、`satisfies` で書く: `Manager` が `task.Stopper` と `orchestration.Sessions` を満たし、`task.Service` が `orchestration.Spawner` を満たし、T5 が `Notifier` と `Badge` を満たす。
- Create: `backend/src/main/electrobun.ts`(Electrobun の機能を上の interface に結ぶ)
  - 通知は `Utils.showNotification` と `onNotificationClick`。バッジは `Dock.setBadge`。
  - フォルダ選びは `Utils.openFileDialog`。ファイルは選ばせず、フォルダを 1 つだけ選ばせる。取り消したときの `[]` は `""` にする。
  - URL を開くのは `Utils.openExternal`。
  - 窓が前にあるかは、`focus` と `blur` で追う(`isFocused` が無い)。
  - 全画面かどうかは、`resize` のたびに `isFullScreen()` を見て `windowFrame` を送る。
  - 通知が押されたら、`unminimize`・`show`・`activate` のあとに `attentionOpen` を送る。
- Modify: `backend/src/main/index.ts`(`compose` を呼び、`BrowserWindow` に `BrowserView.defineRPC({ maxRequestTime, handlers })` を渡すだけ)
- Modify: `backend/src/main/window.ts` とテスト(信号ボタンの位置は、Go の `KeepTrafficLights(20, 28)` に近い `trafficLightOffset`。地の色は Go と同じ RGB(6,7,15))
- Modify: `mise.toml`(`ts:dev` と `ts:build` で、`hutch install && hutch electrobun prepare` を画面のビルドより前に流す。T7 の画面のビルドが devkit を使うため)
- Create: `.claude/rules/ts-main.md`(`main/` の書き方: Electrobun に触れるのは 2 つのファイルだけ、それ以外は interface で受けてテストする、要求の受け手は投げない、起動の順)

**訳し残しの確かめ:** Go の `internal/desktop` の 55 個のテスト関数が、T2〜T6 で「訳した」か「訳さない(理由)」のどちらかに入っていることを、対応表で示す。

**足すテスト(Review Focus 3):**
- 終わりを 2 回求めても片づけは 1 回だけ走る。
- `stopAll` が解決しないときも、上限で終わる。

- [ ] Step 1〜4: T2 と同じ流れ。Step 3 に `mise run ts:build` を足す(Commit: `feat: TS 版の入口で、サービスを組み立てて窓と RPC につなぐ`)

---

### Task 7: 画面の Electrobun 用の実装

**Files:**
- Create: `frontend/src/api/electrobun.ts` とテスト
  - `createElectrobunApi(request): Api`。`request(method, params): Promise<Result<T>>` を受け、`ok: false` なら `ApiError` にして投げる。
  - `ApiError` の作り方は `client.ts` と同じ形にそろえ、共通の部分は `client.ts` から export して使う。
  - 型は `backend/src/rpc/` から `import type` する。
- Create: `frontend/src/app/electrobunEvents.ts` とテスト
  - `connectElectrobunEvents(subscribe): ConnectAgentEvents`。T1 のメッセージを今の `AgentEvent` に写す。
- Create: `frontend/src/app/electrobunWindow.ts` とテスト
  - `connectElectrobunWindow(subscribe): ConnectWindowFrame`。`covered` は常に 0。
- Create: `frontend/src/electrobun-view.d.ts`(`declare module "electrobun/view"`。使う分の型だけを書く)
  - Hutch の無い CI でも `tsc` が通るようにするため。
- Modify: `frontend/vite.config.ts`。`mode === "electrobun"` のときだけ、`electrobun/view` を `../backend/.hutch/devkit/api/browser/index.ts` に向ける。
- Modify: `frontend/src/main.electrobun.tsx`(段階 1 の仮の入口を置き換える)
  - `Electroview.defineRPC({ maxRequestTime, handlers: { messages } })` を作る。
  - それで作った `request` と購読を、上の 3 つに渡して `AppContextProvider` に差し込む。
- Create: `frontend/src/ui/drag.ts`
  - 窓をつかむ所と、つかまない所のスタイルの定数。`--wails-draggable` と `--electrobun-app-region` の両方を持つ。
  - これを次の 7 か所の `--wails-draggable` の代わりに使う: `Shell.tsx`、`SetupScreen.tsx`、`Sidebar.tsx`、`AgentsPanel.tsx`、`ConversationHeader.tsx`、`BarButton.tsx`、`Popover.tsx`。
- Modify: `.claude/rules/web-architecture.md` と `.claude/rules/desktop-api.md`
  - 契約の型の正本に `backend/src/rpc/` を足す。
  - Electrobun の実装を置く場所を書く。
  - 段階 8 まで、Wails 版と並べて持つことを書く。

**足すテスト(Review Focus 1・2):**
- `need_base` の結果は、項目のそろった `ApiError` になる。
- `main.electrobun.tsx` が使う `maxRequestTime` が `Infinity` である(定数を import して確かめる)。
- メッセージ 5 種類をそれぞれ写す。
- 窓をつかむ定数が、両方の変数を持つ。

- [ ] Step 1: テストを書き、落ちることを確かめる(Run: `cd frontend && npm test` / Expected: FAIL)
- [ ] Step 2: 実装する
- [ ] Step 3: Run: `cd frontend && npm run build && npm test && npm run lint && npm run build:electrobun`。Electrobun 向けのビルドの前に、`cd backend && hutch install && hutch electrobun prepare` を流しておく。あわせて `mise run ts:build` を流す / Expected: PASS
- [ ] Step 4: Commit(`feat: TS 版の画面に Electrobun 用の Api とイベントと窓の実装を足す`)

---

## 実機の確かめ(利用者が行う)

段階 6 の確かめ(spec の 4 節「実機で、Go 版と同じ操作が一通りできる」)は、PR の前に利用者が `mise run ts:dev` の窓で行う。

TS 版の状態は Go 版と別の場所に置く。そのため、Go 版のタスクやワークスペースは見えない。

1. 最初の置き場所の設定(リポの根、ワークスペースの根、フォルダ選び)。
2. ワークスペースを作る。
3. タスクを作る(リポを選ぶ。元にするブランチを聞かれたら選ぶ)。
4. 最初の指示を送り、返事を見る。
5. 許可確認に答える。
6. 中断する。
7. 名前を変える。
8. オーケストレーターに昇格し、`ws_spawn` で子のエージェントを作る。
9. 差分と PR の欄を見る。
10. タスクを閉じる。
11. ワークスペースを閉じる。
12. 通知と Dock のバッジを見る。通知の許可を求められるか、許可が無いときにログに残って起動が止まらないかも見る。
13. アプリを終える。claude が残っていないことを `ps` で見る。
14. 窓の赤いボタンで閉じて終えたときも、claude が残っていないことを `ps` で見る。
15. 片づけが詰まって 10 秒の上限で終えたとき、何が残るかを見る(claude のプロセスグループは detached なので残りうる)。
16. webview の受け手がまだ結ばれていないあいだに届いたイベント(起動直後の agentStatus など)が捨てられても、画面が開いたあとの取り直しで正しく出るか。窓を閉じたあと(終わるまでのあいだ)のイベントが、例外にならずに捨てられるか。
17. 画面の受け手が結ばれる前に届いた最初の attentionOpen は捨てられる(Wails 版と同じ)。起動直後に通知を押したとき、困らないか。全画面かどうかは false で始まり、resize まで変わらないので、全画面のまま起動したときに画面の上端の扱いがずれないか。
18. 窓をつかんで動かしたあとの最初のクリックが効くか。
19. `trafficLightOffset` で信号ボタンがどこに出るか。画面の上端のボタンの列(中心が上端から 28px)に揃うか。
20. 起動を待つあいだ: `compose` は最大で 15 秒ほどかかりうる(版の確かめの上限の 10 秒を含む)。そのあいだ窓が出ないのが気にならないか。
21. 窓が前にあるかは「前に無い」で始まるので、起動直後に focus が届くまで、前にあっても通知が出うる。

本物の claude を使う確かめ(段階 4・5 からの申し送り)は、実機の確かめのときに利用者の承認を得て `backend/scripts/claude-smoke.ts` で流す。

- スキルの `!` のシェル(`PreSkillShellCommand`)がガードで拒否されるか。
- `ws_spawn` の途中でタスクを閉じても詰まらないか。
- `.claude/agents/*.md` の `isolation: worktree` が `Agent` の拒否をすり抜けないか。

確かめる手順をスクリプトに足すのは、T6 の報告で提案するにとどめる。

## 段階 7 以降へ残すもの

- 段階 5 のテストの借り。
  - outcome の偽物を `tasktest.Repository` に寄せる。
  - 見張りのテストの壁時計の上限。
  - `promote.test` の `within()` の文。
  - 返事のあいだにプロセスが終わる分岐。
  - `errorText` の式が直に残っている所。
- 1 つしか起動させない仕組み。Go 版にも無い。2 つ起動すると、同じ状態のファイルを取り合う。
- Windows の実機の確かめ(利用者の判断で後)。
- 片づけが 10 秒の上限に当たったときの後始末。claude が残らないよう `Process.kill()` か `Manager.killAll()` で止める。
- 版の確かめ(`checkVersion`)を窓のあとに回し、起動を待たせない。
- Electrobun 版の画面のバンドルに `@wailsio/runtime` が残っている(段階 8 で外す)。
