# 段階 5: app のサービスを TS に移す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go の `internal/app`(イベント、設定、ワークスペース、成果欄、タスク、返事待ち、セッション、オーケストレーション)を `backend/src/app/` に移し、Go のテストを訳して一緒に移す。段階 4 の申し送りのうち、app とアダプターの境目にあるものもここで片づける。画面と入口(`main/`)は段階 6。

**Architecture:** 段階 3 で置いた境界の型のファイル(`app/<ctx>/<Go のファイル名>.ts`)に、Go と同じ名前のサービスのクラスを足す。サービスは domain と境界の型だけを使い、infra を知らない(実装は段階 6 の `main/` が差し込む)。Go の `sync.Mutex` で守っていたところは、エージェントごとの「順番待ち」(Promise をつなぐ小さな補助)で同じ順序を守る。Go の goroutine は、捕まえ損ねのない投げっぱなしの Promise にする。時刻と ID は Go と同じく `Deps` で受ける。

**Tech Stack:** TypeScript 5.9、`bun:test`

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`(4 節の段階 5、5.3 節、5.6 節)

## Global Constraints

- Go のコード(`internal/`、`main.go`)と `frontend/` には触れない。リポの中で `go run` を流さない。利用者の dotfiles・`~/.claude/`・アプリのデータの置き場所に書き込まない。テストで本物の `claude` を起動しない。
- 依存を足さない。
- 層: `app` が import してよいのは `app` と `domain` だけ(`layers.test.ts` が確かめる)。app で `process.platform`・`node:`・`setTimeout` の既定の時計に頼る判定を書かない(時刻は `Deps.now`、待ちの上限は引数で受ける)。
- 決まりは `.claude/rules/ts-domain.md` と `.claude/rules/ts-infra.md` に従う(Go のテストの訳し方、`describe("TestXxx")` は Go のテスト関数と一対一、取り消しは包まずに `signal.reason`、外の取り消しは `signal?.aborted` で見分ける)。T1 で app の書き方を `.claude/rules/ts-app.md` に足し、以降のタスクはそれに従う。
- Go の `ctx context.Context` を取るメソッドは `Promise` を返し、最後の引数に `signal?: AbortSignal`。Go の `context.WithoutCancel` は「`signal` を渡さない」。
- Go の `sync.Mutex`(エージェントごと、マネージャー全体)は、`app/internal/serial.ts` の `Serial`(`run<T>(fn: () => Promise<T>): Promise<T>` で、前の仕事が終わってから次を始める)で表す。Go がロックを持ったまま待っていた所は、同じく `run` の中で待つ。ロックを外して待っていた所は外で待つ。Go のコメントにある「ロックの順序」を変えない。
- Go の `go f()` は `void f().catch(e => console.error(...))`。捕まえ損ねた rejection を残さない(`ts-infra.md` のログの決まりと同じキー)。テストは、投げっぱなしの仕事が終わるのを「イベントが届くまで待つ補助」で待ち、固定の `sleep` に頼らない。
- 段階 4 の申し送り(下の T6 で片づける。ほかのタスクでは触れない):
  - `wsToolsPattern` を app から消し、`tools` を渡されたアダプターが自分で `mcp__tsumugi__*` を `allowedTools` に足す。
  - Skill の `!` のシェル(`PreSkillShellCommand`)にも、エージェントのときは同じガードを掛ける。
  - Manager は `session_lost` のあとの `error` を捨てる(Go の `manager.go` の同じ処理を写せば満たす。T4 で確かめる)。
  - `Process.events()` は読み手 1 人(Manager の pump だけが読む)。
- 各タスクの報告に、Go のテスト関数と TS の `describe` の対応表を入れる。訳さないものは名前と理由を挙げる。

## Review Focus

1. 同じエージェントに、起動の途中で 2 通続けて送る → claude は 1 つだけ起動し、2 通とも送った順に届く(T4。2 通を `await` せずに並べて送るテスト)。
2. エージェントの claude がターンの途中で落ちる → 状態が待ちに戻り、送っていなかったメッセージは溜め置きに残り、次に送ると `resume` で起き直して届く(T4)。
3. `--resume` のセッションが無い(`session_lost`)→ 続く `error` は時系列に出ず、保存したセッション ID を消して、resume なしで 1 回だけ起き直す(T4)。
4. 起動の途中で止める・引退させる → 起動が終わったあと claude が残らず、状態は止めた側の値になる(T4)。
5. エージェントが止まったあとに許可確認に答える・同じ確認に 2 回答える → 例外で落ちず、Go と同じエラー(`NotFound` か `Conflict`)が返り、時系列は 1 回だけ「答えた」になる(T4)。

---

### Task 1: app のイベント、順番待ち、設定・ワークスペース・成果欄のサービス

**Files:**
- Create: `backend/src/app/events.ts`(Go の `internal/app/events.go`。`Publisher` と `Event` の型)
- Create: `backend/src/app/internal/serial.ts` とテスト(上の `Serial`)
- Create: `backend/src/app/apptest/recorder.ts`(テストを持たない補助。Go の `internal/app/apptest`。受け取った順にイベントを持ち、「この条件のイベントが来るまで待つ」`waitFor(pred, timeoutMs)` を足す。ファイル名は bun に流されないよう `.ts`、テストのファイルからだけ import する)
- Modify: `backend/src/app/settings/`(`service.ts` を足す。Go の `settings/service.go`)、`backend/src/app/workspace/service.ts`、`backend/src/app/outcome/service.ts`(サービスのクラスを足す)とテスト
- Create: `.claude/rules/ts-app.md`(app の書き方: 置き場所、`Serial`、投げっぱなしの Promise、`Deps`、テストで待つ補助。`ts-infra.md` の層の節から参照する)

**訳す Go のテスト:** `internal/app/settings`(1)・`workspace`(12)・`outcome`(14)の全部。

**Interfaces:**
- Produces: `Publisher { publish(e: Event): void }`、`Event`(Go の型と同じ名前の判別共用体)、`class Serial`、`class Recorder implements Publisher`、`settings.Service`・`workspace.Service`・`outcome.Service`(コンストラクタは Go の `New` の引数を 1 つの `Deps` で受ける)。

- [ ] Step 1: Go のテストを訳し、`Serial` のテスト(並べた 3 つの仕事が始めた順に 1 つずつ動く、前が投げても次は動く)を書き、落ちることを確かめる(Run: `mise run ts:test` / Expected: FAIL)
- [ ] Step 2: 実装し、`ts-app.md` を書く
- [ ] Step 3: Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS
- [ ] Step 4: Commit(`feat: TS 版に app のイベントと、設定・ワークスペース・成果欄のサービスを足す`)

---

### Task 2: タスクのサービス

**Files:**
- Modify: `backend/src/app/task/service.ts` とテスト、Create: `branch.ts`・`promote.ts`・`spawn.ts` とテスト(Go の `internal/app/task` のファイルに合わせる)

**訳す Go のテスト:** `internal/app/task` の 54 個の全部。

**Interfaces:**
- Consumes: T1 の `Publisher`・`Serial`・`Recorder`、段階 3 で置いた `app/task/{git,repository,service}.ts` の境界の型。
- Produces: `task.Service`(Go の `Service` の公開メソッドと同じ名前の camelCase)。orchestration が使う `Spawn`・`Branch` の入口(Go の `orchestration.Tasks`・`Spawner` を満たす形)。

- [ ] Step 1〜4: T1 と同じ流れ(Commit: `feat: TS 版にタスクのサービスを足す`)

---

### Task 3: 返事待ちの見張り

**Files:**
- Modify: `backend/src/app/attention/watcher.ts` とテスト(Go の `watcher.go`。`closeTimeout` の 1 秒は引数で受け、テストでは短くする)

**訳す Go のテスト:** `internal/app/attention` の 10 個の全部。

- [ ] Step 1〜4: T1 と同じ流れ(Commit: `feat: TS 版に返事待ちの見張りを足す`)

---

### Task 4: セッションのマネージャー

**Files:**
- Create: `backend/src/app/session/manager.ts`・`recover.ts` とテスト(Go の `manager.go`・`recover.go`。テストは Go の `manager_test.go`・`deliver_test.go`・`recover_test.go` に合わせて 3 つに分ける)
- Create: `backend/src/app/session/fakecli.ts`(テストを持たない補助。`session.Adapter` と `Process` の偽物。送った文・中断・返事・止めた回数を記録し、イベントをテストから流せる。`events()` は読み手 1 人)

**Go との違い:** Go の `Process.Events()`・`Commands()` のチャネルは、段階 4 の `events(): AsyncIterable` と `commands(): Promise<Maybe<...>>` になっている。Go の `watchCommands` は `commands()` を 1 回待つ形にする。Go の `SpecFunc` はそのまま(`(t, a) => StartOptions`。役割ごとの中身を作るのは段階 6 の `main/`)。

**訳す Go のテスト:** `internal/app/session` の 41 個の全部(manager 28、deliver 9、recover 4)。

**Interfaces:**
- Consumes: T1 の `Publisher`・`Serial`・`Recorder`、段階 4 の `app/session/cli.ts`(`Adapter`・`Process`・`StartOptions`)、`app/session/errors.ts`(`QueuedError`)、`app/session/repository.ts`。
- Produces: `class Manager`(Go の公開メソッド: `send`・`deliver`・`enqueue`・`commands`・`interrupt`・`respondPermission`・`answerQuestion`・`stop`・`retire`・`reinstate`・`stopAll`・`status`・`timeline`)、`recover`。

- [ ] Step 1: Go のテストを訳し、Review Focus 1〜5 のテストを足し、落ちることを確かめる
- [ ] Step 2: 実装する(エージェントごとの `Serial` と、マネージャー全体の `Serial` を Go のロックの順序のまま使う。pump は `for await` で `events()` を読み、終わったら Go の `exited` を流す)
- [ ] Step 3: Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS。偽物を使うテストを 3 回続けて流しても揺れないことを確かめる
- [ ] Step 4: Commit(`feat: TS 版にセッションのマネージャーを足す`)

---

### Task 5: オーケストレーションのサービス

**Files:**
- Modify: `backend/src/app/orchestration/service.ts` とテスト、Create: `handoff.ts` とテスト(Go の `service.go`・`handoff.go`)

**Go との違い:** Go はソケット(wsapi)から `Service` を呼んでいた。TS では `Service` が段階 4 の `WsHandlers`(`app/orchestration/tools.ts`)を `implements` で満たし、`wsTools(role, caller, service)` に渡せば道具の処理になる。handoff で `Task` のオーケストレーターを読む所は、domain の `orchestratorIfAny` を通す(段階 2 の申し送り)。

**訳す Go のテスト:** `internal/app/orchestration` の 18 個の全部。

**Interfaces:**
- Consumes: T2 の `task.Service`、T4 の `Manager`(Go の `Sessions`・`Timeline` の interface を満たす形)、段階 4 の `WsHandlers`・`wsTools`。
- Produces: `orchestration.Service implements WsHandlers`、`handoff`。

- [ ] Step 1: Go のテストを訳す。足すテスト: `Service` を `wsTools` に渡して `ws_msg` を呼ぶと、相手のエージェントに `Manager` 経由で届く(偽の CLI)。落ちることを確かめる
- [ ] Step 2〜4: 実装、PASS の確認、Commit(`feat: TS 版にオーケストレーションのサービスを足す`)

---

### Task 6: 段階 4 の申し送りを片づける

**Files:**
- Modify: `backend/src/app/session/cli.ts`(`wsToolsPattern` を消す)、`backend/src/infra/agent/claude/adapter.ts`(`opts.tools` があれば `allowedTools` に `mcp__tsumugi__*` を足す)とテスト、`backend/scripts/claude-smoke.ts`(`wsToolsPattern` を使う所)
- Modify: `backend/src/infra/agent/claude/hook.ts`(エージェントのときは `PreSkillShellCommand` にも同じ `checkTool` を掛ける。道具の名前は入力の `tool_name`(`Bash` か `PowerShell`)、入力は `tool_input.command`。fail closed。SDK の型は `sdk.d.ts` の `PreSkillShellCommandHookInput` で確かめる)とテスト
- Modify: `.claude/rules/ts-infra.md`(ガードの行に `PreSkillShellCommand` を足す)

- [ ] Step 1: 落ちるテストを書く(道具を渡すと `--allowedTools` に `mcp__tsumugi__*` が入り、渡さなければ入らない。`PreSkillShellCommand` で `git switch main` が拒否され、害の無いコマンドは通り、壊れた入力は拒否)
- [ ] Step 2〜3: 実装、Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS
- [ ] Step 4: Commit(`fix: TS 版で、ws の道具の許可をアダプターに移し、スキルのシェルにもガードを掛ける`)
- [ ] Step 5: 訳し残しの確かめ: 各タスクの対応表を合わせ、Go の `internal/app` の全テスト関数(150 個)が「訳した」か「訳さない(理由)」のどちらかに入っていること
