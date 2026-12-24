# 段階 4: Claude のアダプターを TS に移す 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude Code の起動、入出力、許可確認、ガード、`ws_*` の道具、スキルのプラグイン、起動前の確認を、Claude Agent SDK の上に作り直す。app には CLI に依存しない境界だけを見せ、SDK の型は `infra/agent/claude/` の外に出さない。Go 版には触れない。

**Architecture:** app の境界(`app/session/cli.ts`: 起動の指定、`Adapter`、`Process`、道具の定義)は Go の `internal/app/session/cli.go` を TS に写し、Go のフックとソケットの代わりに「ガードの範囲」と「道具の定義」を足す。`ws_*` の道具の中身(名前、説明、入力の形、返す文)は CLI に依存しない形で `app/orchestration/tools.ts` に置き、処理は段階 5 の orchestration のサービスに任せる(この段階では interface だけ)。ガードの fs の部分(実パスの解決、detached の判定)は CLI に依存しない `infra/agent/guard.ts` に置く。Claude のアダプター(`infra/agent/claude/`)がこれらを SDK の `query()`・`canUseTool`・`hooks.PreToolUse`・`createSdkMcpServer` に結びつける。claude の起動は `proc.ts` の新しい関数を `spawnClaudeCodeProcess` から呼び、子ごと止める。

**Tech Stack:** TypeScript 5.9、`bun:test`、`@anthropic-ai/claude-agent-sdk` 0.3.358、`zod` 4

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`(4 節の段階 4、5.3 節)

## Global Constraints

- Go のコード(`internal/`、`main.go`)と `frontend/` には触れない。リポの中で `go run` を流さない。利用者の dotfiles と `~/.claude/` に書き込まない。テストで利用者の本物の `claude` を起動しない(T5 の、利用者に断ってから流す確かめを除く)。
- 依存を足すのは `@anthropic-ai/claude-agent-sdk`(`0.3.358` に固定)と `zod`(`^4` の今の版に固定)だけ。`backend/package-lock.json` も更新する(CI は lockfile の差を見る)。SDK の optional の claude 本体は使わない(スペック 5.3 節。claude は利用者が入れたものを `pathToClaudeCodeExecutable` で渡す)。
- 層: SDK と zod を import してよいのは `backend/src/infra/agent/claude/` の中だけ(T1 で `layers.test.ts` に足す)。app と domain は SDK の型を知らない。`node:child_process` は今までどおり `infra/proc/proc.ts` だけ。
- 決まりは `.claude/rules/ts-infra.md` と `.claude/rules/ts-domain.md` に従う(取り消しは包まずに `signal.reason`、外の取り消しは `signal?.aborted` で見分ける、Go の slog は console、Go の t.Skip は probe と `test.skipIf`、`describe("TestXxx")` は Go のテスト関数と一対一)。
- SDK の指定(調べた結果。違えば報告で上げる):
  - `systemPrompt` は `{ type: "preset", preset: "claude_code", append: <役割の指示>, snapshot: false }`(省くと既定のプロンプトが空になる。`snapshot: false` は Go が再開のたびに `--append-system-prompt` を渡していたのと同じにするため)。
  - `settingSources` は渡さない(省くと `claude -p` と同じく全部を読む。スペック 5.3 節の「普段と同じ設定」)。
  - `permissionMode` は Go と同じ(オーケストレーターは `"default"`、エージェントは渡さない)。
  - `env` は `{ ...process.env, ...足す分 }`(SDK は置き換えるため)。
  - `hooks.PreToolUse` の matcher は Go の `hooks.json` と同じ `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell`、`onFailure: "block"`。許可のときは `{}` を返す(利用者の権限設定を飛ばさない)。
  - in-process の MCP サーバーのキーと名前は `tsumugi`。道具の名前は `mcp__tsumugi__ws_msg` などになる。
- 道具の名前の変更: `backend/src/domain/timeline/item.ts` の `toolWsMsg`・`toolWsLs`・`toolWsSpawn`・`toolWsBranch` を `mcp__tsumugi__<道具>` に替え、テストも合わせる(Go の定数は変えない)。オーケストレーターの許可リストで使う `mcp__tsumugi__*` を `app/session/cli.ts` に定数 `wsToolsPattern` として置く(使うのは段階 5)。
- claude の最低の版は `2.1.295`(Go と同じ。フックの `onFailure: "block"` のため。SDK の既定の受け渡しはこれで足りる)。動作を確かめた版(`testedVersion`)は `2.1.358`(SDK 0.3.358 が同梱する版)。
- Windows: 起動できるのは PATH の上の `claude.exe` だけ(`.cmd` は起動しない。ts-infra.md の決まりのまま)。見つからないときは Go と同じ文のエラー。子ごと止めるのは `taskkill /T /F /PID <pid>` を `proc.run` で流して行う(Job Object は使わない。**この計画の判断**: `bun:ffi` を infra に入れずに済むため。代わりに、アプリが落ちたときに Windows では孫が残りうる。段階 7 の実機の確認で見る)。
- テストは本物の claude を使わない。`spawnClaudeCodeProcess` に偽のプロセス(stdin の行を読み、stdout に stream-json の行を流す)を渡し、Go の録画(`internal/infra/claude/testdata/*`)を `backend/src/infra/agent/claude/testdata/` に写して流す。
- 各タスクの報告に、Go のテスト関数と TS の `describe` の対応表を入れる。Go のテストのうち「SDK が仕組みごと置き換えるので訳さない」ものは、名前と理由を報告に挙げる(調べた分類の一覧は T 各タスクの Files に書いた)。

## Review Focus

1. 許可確認に返事をする前に CLI が取り下げた(`signal` の abort)→ 画面の確認は「期限切れ」になり、あとで来た返事は無視される(T4。取り下げてから返事を送るテストを足す)。
2. ガードのフックが例外を投げた・入力が文字列でない → 道具は動かない(fail closed)(T3。`tool_input` の値が数や null や配列のときと、判定の関数が投げたときに拒否になるテストを足す)。
3. 「止める」・アプリの終了 → claude と、その子のコマンド(長く動く `sleep` など)が残らない(T1。実プロセスで孫まで止まるテスト。Windows は `skipIf` で taskkill の形)。
4. claude がすぐ落ちる・`--resume` のセッションが無い → 時系列に `error` か `session_lost` が 1 回だけ出て、イベントの流れが閉じる。自分で止めたあとは `error` を出さない(T4)。
5. 道具を呼んだエージェントの取り違え → `ws_*` の処理には、そのセッションを起動したエージェントの ID が必ず渡る(閉包。2 つのセッションを並べて呼ぶテストを T3 に足す)。

---

### Task 1: 境界の型、依存、claude の起動

**Files:**
- Create: `backend/src/app/session/cli.ts`(Go の `internal/app/session/cli.go` の写しに、下の差分を足す)
- Modify: `backend/src/infra/proc/proc.ts` とテスト(claude 用の起動と、子ごと止める関数。`lookPath` を全 OS で公開)
- Modify: `backend/src/layers.test.ts`(SDK と zod を `infra/agent/claude/` だけに限る。見本のテストも)
- Modify: `backend/package.json`、`backend/package-lock.json`
- Modify: `backend/src/domain/timeline/item.ts` とテスト(道具の名前)

**Interfaces:**
- Produces(`app/session/cli.ts`):
  - `StartOptions`: Go の `StartOptions` から `PluginDir`・`GuardProbe` を外し、`pluginDir: fspath.Abs`(スキルだけのプラグイン)、`guard: Maybe<GuardScope>`(エージェントのときだけ)、`tools: readonly ToolSpec[]`、`caller: agent.ID` を足す。ほかは Go と同じ名前の camelCase(`cwd`、`systemPrompt`、`model`、`resume: agent.SessionID`、`env: readonly string[]`、`permissionMode`、`allowedTools`、`disallowedTools`)。
  - `GuardScope`: `guard.decide` に要る「役割と worktree」(Go の hook が環境変数 `WS_ROLE`・`WS_WORKTREE` から読んでいたもの)。形は domain の `guard` の引数に合わせる。
  - `ToolSpec`: `{ name: string; description: string; input: Readonly<Record<string, { description: string; optional: boolean }>>; handle(args: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ToolResult> }`、`ToolResult = { text: string; isError: boolean }`(入力は文字列だけ。今の `ws_*` は全部文字列)。
  - `Adapter`: `prepare(opts, signal?): Promise<StartOptions>`、`start(opts, signal?): Promise<Process>`、`commands(opts, signal?): Promise<Maybe<command.Command[]>>`(Go の probe。エージェントを起動せずに `/` の一覧を取る)。
  - `Process`: `events(): AsyncIterable<timeline.Event>`(終わると閉じる)、`commands(): Promise<Maybe<command.Command[]>>`(取れなければ ok: false)、`sendUser(text)`、`interrupt()`、`respondPermission(requestID, allow, input: unknown, denyMessage)`、`stop(timeoutMs): Promise<void>`。
  - `wsToolsPattern = "mcp__tsumugi__*"`。
- Produces(`proc.ts`): `lookPath(cmd, env?): string`(全 OS。今の win32 の探し方に、POSIX の「PATH の中で実行できるファイル」を足す。Go の `exec.LookPath`)と、claude 用の `spawnGroup(cmd, args, { cwd, env, signal }): GroupProcess`(POSIX は `detached: true` で起動してグループの長にし、`kill(sig)` はグループへ送る。win32 は `taskkill /T /F` で木ごと止める。`stdin`・`stdout`・`stderr`・`pid`・`exitCode`・`killed`・`on/once/off("exit"|"error")` を持つ。SDK の `SpawnedProcess` を満たせる形)。止めたあと、Go の `unixGroup.end` と同じく残った子に SIGTERM → 1 秒 → SIGKILL。
- Consumes: domain の `agent`・`command`・`fspath`・`timeline`・`guard`、`Maybe`。

- [ ] **Step 1: 落ちるテストを書く**
  - `proc.test.ts`: `spawnGroup` で起動した子が孫(`sleep` 相当を長く動かす)を持つとき、`kill` のあと孫も残らない(pid を書かせて `kill(pid, 0)` で見る。Review Focus 3)。POSIX の `lookPath` が PATH の実行できるファイルを見つけ、実行できないファイルと作業ディレクトリは見ない。
  - `layers.test.ts`: `@anthropic-ai/claude-agent-sdk` と `zod` を `infra/agent/claude/` の外から import すると落ちる(見本の文字列で確かめる)。
  - `item.test.ts`: 道具の名前を新しい値に替える。

  Run: `mise run ts:test` / Expected: FAIL

- [ ] **Step 2: 実装し、依存を足す**(`cd backend && hutch pm install @anthropic-ai/claude-agent-sdk@0.3.358 zod@<今の 4.x>` のように Hutch の npm を通して入れ、版を固定する。optional の claude 本体を lockfile に入れるかは npm の既定に任せ、報告に書く)
- [ ] **Step 3: 決まりを足す**(`.claude/rules/ts-infra.md` の外のコマンドの節: claude は `spawnGroup` で起動する、Windows は taskkill、SDK と zod は `infra/agent/claude/` だけ)
- [ ] **Step 4: 通ることを確かめる**(Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS)
- [ ] **Step 5: Commit**(`git commit -m "feat: TS 版に CLI の境界の型と claude の起動を足す"`)

---

### Task 2: SDK のメッセージから時系列のイベントへの写しと、版の確認

**Files:**
- Create: `backend/src/infra/agent/claude/protocol.ts` とテスト(SDK の `SDKMessage` と `canUseTool` の呼び出しを `timeline.Event` に写す純粋な関数。Go の `protocol.go` の `ParseLine` と `ParseInitialize` に当たる)
- Create: `backend/src/infra/agent/claude/version.ts` とテスト(Go の `version.go`。`claude --version` は `proc.run` で読む)
- Create: `backend/src/infra/agent/claude/options.ts` とテスト(`StartOptions` から SDK の `Options` を組み立てる純粋な関数。Go の `Args`。`spawnClaudeCodeProcess`・`canUseTool`・`hooks`・`mcpServers` は T4 で差し込むので、ここでは受け取って入れるだけ)

**訳す Go のテスト**(`internal/infra/claude/protocol_test.go`・`version_test` 相当): `TestArgsAgent`・`TestArgsResumeAndModel`・`TestArgsWithRestrictions`(→ Options の組み立て)、`TestParseLineInit`・`Assistant`・`ToolResult`・`Result`・`ResultErrors`・`SessionLost`・`Permission`・`AskUserQuestion`・`PermissionCancelled`・`UnknownIsIgnored`・`Lenient`(→ SDK のメッセージの object を入れてイベントを見る。許可確認は canUseTool の引数から、取り下げは signal の abort から作る関数で)、`TestParseInitialize`・`TestParseInitializeIgnoresOthers`(→ `SlashCommand[]` から `command.Command[]`)、`TestParseVersion`・`TestCheckVersion`、`TestRequireMinVersionCanceled`。訳さない: `TestParseLineBroken`・`TestEncodeRoundTrip`・`TestEncodeInitialize`・`TestParseLineIgnoresInitializeResponse`(行の読み書きと initialize は SDK がする)。

**Interfaces:**
- Produces: `eventsOf(msg: SDKMessage): timeline.Event[]`、`permissionRequest(toolName, input, { requestId, toolUseID }): timeline.Event`、`permissionExpired(requestId): timeline.Event`、`commandsOf(cmds: SlashCommand[]): command.Command[]`、`sdkOptions(opts: StartOptions, parts): Options`、`checkVersion(bin, signal?): Promise<{ version: Maybe<string>; warning: string }>`、`requireMinVersion(bin, signal?): Promise<void>`、`minVersion = "2.1.295"`、`testedVersion = "2.1.358"`。

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**(SDK のメッセージは Go の録画の行を JSON.parse した object を使う。Run: `mise run ts:test` / Expected: FAIL)
- [ ] **Step 2: 実装する**(Go の写しの決まりのまま。SDK の型で項目が無いか型が違うときは、Go の `Lenient` と同じく項目ごとに読み飛ばす。`SlashCommand` の説明の末尾の出どころ(Go の `descriptionEnding`)は、実行時の object にあれば Go と同じく落とし、型に無ければ報告に書く)
- [ ] **Step 3: 通ることを確かめる**(Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS)
- [ ] **Step 4: Commit**(`git commit -m "feat: TS 版の Claude のアダプターに、SDK のメッセージの写しと版の確認を足す"`)

---

### Task 3: ガードのフックと `ws_*` の道具

**Files:**
- Create: `backend/src/infra/agent/guard.ts` とテスト(CLI に依存しないガードの入口。Go の `internal/hook/hook.go` の、実パスの解決(`resolveRealPath`)、worktree の detached の判定(`detached`)、判定の呼び出し。入力は「道具の名前と入力(unknown)」と `GuardScope`、返すのは `{ deny: true; reason } | { deny: false }`)
- Create: `backend/src/infra/agent/claude/hook.ts` とテスト(上を `hooks.PreToolUse` の関数にする。拒否は `{ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason } }`、許可は `{}`)
- Create: `backend/src/app/orchestration/tools.ts` とテスト(`ws_msg`・`ws_ls`・`ws_spawn`・`ws_branch` の `ToolSpec` を役割ごとに作る関数。名前、説明、入力の形は Go の `internal/mcp/server.go` の原文のまま、返す文と失敗の扱いは Go の `internal/wsapi/server.go` の `handle` のまま(`ErrQueued` の文 `queuedNote` を含む)。処理は interface `WsHandlers`(段階 5 で orchestration のサービスが満たす)に任せる)
- Create: `backend/src/infra/agent/claude/tools.ts` とテスト(`ToolSpec[]` を `createSdkMcpServer({ name: "tsumugi", ... })` と `tool()` に結びつける。入力の形は zod の `z.string()` / `.optional()` と説明に写す。`ToolResult` を `CallToolResult` に写す)

**訳す Go のテスト:** `internal/hook`: `TestResolveRealPath`・Windows の `TestResolveRealPathWithVolume`・`RootRelativeLink`・`Junction`(`skipIf`)、`TestDetached`(→ `guard.ts`)、`TestRunWritesDenyJSON`・`TestRunDeniesSiblingWorktree`・`TestRunDeniesEditWithoutBranch`・`TestRunOrchestratorUnaffected`(→ `hook.ts`。入力は PreToolUse の形、範囲は閉包)。`internal/mcp`: `TestToolsByRole`・`TestMsgForwardsToSocket`・`TestSpawnForwardsToSocket`・`TestBranchForwardsToSocket`・`TestLsReturnsAppText`・`TestMsgQueuedReturnsNote`・`TestBranchErrorFromApp`・`TestToolErrorFromApp`(→ `tools.ts`。ソケットの代わりに偽の `WsHandlers`)。訳さない: `TestToolErrorWhenUnreachable`・`TestOutsideTsumugi`・`TestRunServesStdio`(ソケットと stdio の MCP サーバーが無くなる)。

**Interfaces:**
- Consumes: T1 の `GuardScope`・`ToolSpec`・`ToolResult`、domain の `guard.decide`。
- Produces: `checkTool(scope: GuardScope, toolName: string, input: unknown, signal?): Promise<GuardVerdict>`、`preToolUseHook(scope): HookCallback`、`wsTools(role, caller: agent.ID, handlers: WsHandlers): ToolSpec[]`、`WsHandlers`(`message(caller, to, text, signal?)`・`list(caller, signal?)`・`spawn(caller, input, signal?)`・`branch(caller, name, signal?)`。引数と戻り値の型は Go の `orchestration.Service` の `Message`・`Members`・`Spawn`・`Branch` に合わせ、一覧の文を作る処理は Go の wsapi から `tools.ts` に移す)、`mcpServer(tools: ToolSpec[])`。

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**

  Review Focus 2: `checkTool` に `tool_input` の値が数・null・配列のものを渡すと拒否になる。判定が投げたときも拒否になる(Go のフックは `onFailure: block` で道具を止めていた。TS は関数の中で捕まえて拒否を返し、さらに `onFailure: "block"` も付ける)。
  Review Focus 5: 2 つの caller で `wsTools` を作り、それぞれの `ws_msg` を呼ぶと、偽の `WsHandlers` にそれぞれの caller が渡る。

  Run: `mise run ts:test` / Expected: FAIL

- [ ] **Step 2: 実装する**(段階 2 の申し送り: SDK の `tool_input` は unknown なので、文字列でない値は `""` にそろえてから `guard.decide` に渡す)
- [ ] **Step 3: 通ることを確かめる**(Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS)
- [ ] **Step 4: Commit**(`git commit -m "feat: TS 版にガードのフックと ws の道具を足す"`)

---

### Task 4: プロセスとアダプター

**Files:**
- Create: `backend/src/infra/agent/claude/process.ts` とテスト(`query()` を入力を流し続ける形で使い、`Process` を満たす。Go の `process.go`)
- Create: `backend/src/infra/agent/claude/adapter.ts` とテスト(`Adapter` を満たす。`prepare` は Go の `prepare.go`・`prepare_windows.go`・`gitbash_windows.go`(Git Bash を探し、`CLAUDE_CODE_GIT_BASH_PATH` と `CLAUDE_CODE_USE_POWERSHELL_TOOL=0` を env に、`PowerShell` を `disallowedTools` に足す)と、エージェントのときの最低の版の確認。`commands` は Go の `probe.go`(`settings: { disableAllHooks: true }`、`strictMcpConfig: true`、`persistSession: false`、env `ENABLE_CLAUDEAI_MCP_SERVERS=false`、`supportedCommands()` を取って `close()`))
- Create: `backend/src/infra/agent/claude/fake.test.ts`(テストを持たない共有の補助。偽のプロセス: stdin の `control_request` の `initialize` に同じ `request_id` で `initialize.json` の中身と `hook_on_failure_supported: true` を返し、`user` の行が来るたびに録画の次のターン(`result` の行まで)を流し、`can_use_tool` を流したら返事を待つ。`hook_callback` と `mcp_message` の要求を合成して流せる)
- Create: `backend/src/infra/agent/claude/testdata/`(Go の `internal/infra/claude/testdata/` の 5 ファイルを写す)

**訳す Go のテスト:** `fixtures_test.go` の `TestFixtureChat`・`TestFixturePermission`・`TestFixtureInterrupt`・`TestFixtureHookDeny`(拒否は合成した `hook_callback` で)、`process_unix_test.go` の `TestProcessWithFakeCLI`・`TestProcessExitCodeBecomesError`・`TestProcessStopKillsAfterTimeout`・`TestProcessStopWhenStdinIsFull`・`TestProcessStopKillsChildren`・`TestProcessEventsCloseWhenGrandchildHoldsStdout`・`TestProcessSendsInitializeAndYieldsCommands`・`TestProcessCommandsClosesWithoutResponse`、`process_windows_test.go` の `TestProcessStopKillsJob`・`TestProcessExitEndsLeftoverChildren`(taskkill の形で。`skipIf`)、`prepare_test.go` の `TestWindowsOptions`・`TestPrepareRefusesOldClaude`・`TestPrepareSkipsChecksWithoutGuardProbe`(→「エージェントでなければ版を確かめない」)、`gitbash_windows_test.go` の `TestFindGitBash`、`probe_unix_test.go` の `TestProbeArgs`・`TestProbeCommands`・`TestProbeCommandsFailsWithoutResponse`・`TestProbeCommandsStopsAtDeadline`。訳さない: `hookcheck_test.go` の 3 つと `TestPrepareChecksHookOnNewClaude`・`TestPrepareRefusesWhenHookDoesNotDeny`(フックがアプリの中で動く。スペック 5.3 節)、`main_test.go`、`process_test.go` の行の読み取り 2 つ(SDK が読む)。

**Interfaces:**
- Consumes: T1 の `spawnGroup`・`lookPath`・境界の型、T2 の写しと `sdkOptions`、T3 の `preToolUseHook`・`mcpServer`。
- Produces: `class ClaudeAdapter implements session.Adapter`(コンストラクタで claude の実行ファイルの場所と、テスト用に `spawnClaudeCodeProcess` の差し替えを受ける)。

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**

  Review Focus 1: `can_use_tool` を流したあと、返事の前に `control_cancel_request` を流すと `permission_resolved`(期限切れ)が出て、そのあと `respondPermission` を呼んでもエラーにならず何も送らない。
  Review Focus 4: 偽のプロセスが 0 でない終了コードで落ちると `error` が 1 回だけ出て `events()` が閉じる。`stop` のあとに落ちても `error` は出ない。`startup_failure_reason: "resume_target_not_found"` の result で `session_lost` が出る。

  Run: `mise run ts:test` / Expected: FAIL

- [ ] **Step 2: 実装する**(SDK の例外("Claude Code process exited with code N")を Go の「claude が終了しました（コード N）: <stderr の末尾>」の `error` に写す。stderr は `spawnGroup` の stderr から自前で末尾を持つ。`stop` は Go と同じく、中断 → `close()` → `timeoutMs` 待ち → グループを止める → 終わるまで待つ。孫が stdout を持ったままでも、子が終わったら stdout を閉じて `events()` を閉じる)
- [ ] **Step 3: 通ることを確かめる**(Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS)
- [ ] **Step 4: Commit**(`git commit -m "feat: TS 版の Claude のアダプターに、プロセスと起動前の確認を足す"`)

---

### Task 5: スキルのプラグイン、録り直しの道具、実機の確かめ

**Files:**
- Create: `backend/src/infra/plugin/plugin.ts` とテスト(Go の `internal/infra/plugin` のうち、スキルだけを置き場所にコピーし、manifest の sha256 で利用者の編集を上書きしない処理。`{{TSUMUGI_BIN}}` を埋める処理は無くなる)
- Create: `backend/src/infra/plugin/files/`(Go の `internal/infra/plugin/files/` から `.claude-plugin/plugin.json` と `skills/agent-rules/SKILL.md`・`skills/orchestrator/SKILL.md` を写す。`.mcp.json` と `hooks/hooks.json` は写さない)。中身をビルドに入れる手段は Bun の `import ... with { type: "text" }`(**この計画の判断**。`hutch electrobun prepare` の型検査とビルドで読めなければ、文字列を持つ TS のモジュールに替え、報告に書く)
- Create: `backend/scripts/claude-smoke.ts`(実機の確かめ。一時ディレクトリに git のリポと worktree を作り、利用者の claude を `ClaudeAdapter` で起動して、(1) 許可確認が出て許可できる、(2) worktree の外への Write がガードで拒否される、(3) `ws_ls` と `ws_spawn` を偽の `WsHandlers` で呼べる、を順に流して結果を出す。既定のテストでは流さない)
- Create: `backend/scripts/claude-record.ts`(Go の `record_test.go` に当たる録り直しの道具。SDK 経由で本物の claude を起動し、stdin と stdout を写して、Go と同じ正規化(キーの並べ替え、uuid を 0、一時のパスを `<tmp>`)で `testdata/` に書く。既定では流さない)

**訳す Go のテスト:** `TestInstallFresh`・`TestInstallKeepsUserEdits`・`TestInstallUpdatesUntouched`・`TestInstallRecreatesDeleted`。訳さない: `TestHooksJSONIsValid`・`TestInstallEmbedsSelfBin`・`TestInstallRewritesWhenSelfBinChanges`・`TestInstallReplacesOnlyJSON`(埋め込む JSON が無くなる)、`record_test.go` の `TestRecord`(スクリプトに替える)。

- [ ] **Step 1: Go のテストを訳し、落ちることを確かめる**(Run: `mise run ts:test` / Expected: FAIL)
- [ ] **Step 2: 実装する**
- [ ] **Step 3: 通ることを確かめる**(Run: `mise run ts:test && mise run ts:typecheck` / Expected: PASS)。訳し残しが無いことを確かめる: 各タスクの報告の対応表を合わせ、Go の `internal/infra/claude`・`internal/hook`・`internal/mcp`・`internal/infra/plugin` のテスト関数が「訳した」か「訳さない(理由)」のどちらかに必ず入っていること
- [ ] **Step 4: Commit**(`git commit -m "feat: TS 版にスキルのプラグインと、Claude の実機の確かめの道具を足す"`)
- [ ] **Step 5: 実機で確かめる**(利用者の claude を使い、利用者の利用枠を少し使うので、コントローラーが利用者に断ってから `cd backend && hutch run scripts/claude-smoke.ts` を流す。結果を PR の説明に書く)
