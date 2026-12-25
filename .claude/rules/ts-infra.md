---
paths: ["backend/src/infra/**/*.ts", "backend/src/app/**/*.ts"]
---

# TS Infra

バックエンドの層と依存の向き、Repository と外部境界の置き場所、配線(DI)と、`backend/src/infra` の書き方。外に触れるとき(プロセス・git と gh・fs・OS・ガード)は [backend-external](backend-external.md)、エラーの包み方は [error-handling](error-handling.md)、名前・文字列・値オブジェクトの扱いは [ts-domain](ts-domain.md) に従う。

## Rule

### 層と依存方向

```
main(入口。窓、RPC の受け手、画面向けの型とエラーの変換、画面へのメッセージ、通知と Dock、配線)
  │
  ▼
app(ユースケース = Service / session.Manager、Repository / 外部境界の interface、Event / Publisher)
  ▲
  │
infra(filestore = state.json と events/*.jsonl と commands.json と溜め置き、git = git(デフォルトブランチの問い合わせにだけ gh も使う)、github = origin の判定と gh の PR、ghq = `ghq root` を調べるだけ、reposcan = 置き場所の下のリポジトリを探す、workspacedir、agent/claude = Claude のアダプター(Agent SDK)、agent/guard = ガードのフック、plugin = 同梱プラグイン、shellenv = ログインシェルの環境変数、config = OS ごとの場所、logfile = ログのファイル、proc = 外のコマンドの起動)

domain(集約・値オブジェクト・ドメインエラー・フックの判定 guard)← どの層からも参照してよい
rpc(画面との契約の型)← main と frontend が参照する
```

- 依存は `main → app ← infra`。`domain` はどこにも依存しない([ts-domain](ts-domain.md) の「依存の境界」)。横の依存と逆向きの依存は禁止。
- `app` が import してよいのは `app` と `domain` だけ(`import type` も含む。`node:` と npm も使わない)。app のサービスの書き方は [ts-app](ts-app.md) に置く。
- `infra` が import してよいのは `infra`・`domain`・`node:` のモジュール・npm のパッケージと、`app` の型だけ。`app` は文の全体が型だけの `import type` / `export type` で指す(`import { type X }` は値の import とみなす)。`bun:` は使わない。
- `main/` を import してよいのは `main/` だけ。実装を名指しして配線するのは `main/`。`main/` の書き方は [ts-main](ts-main.md) に置く。
- `rpc/` は `rpc/` の外を何も import しない。frontend が backend を指すのは `rpc/` の型(`import type` / `export type`)だけ([rpc-api](rpc-api.md))。
- `electrobun`(と `electrobun/*`)を使うのは `main/` だけ。infra・app・domain では使わない。
- Agent SDK(`@anthropic-ai/claude-agent-sdk` と `@anthropic-ai/claude-agent-sdk/*`)と `zod`(と `zod/*`)を import してよいのは `infra/agent/claude/` の中だけ(型だけの import も)。app と domain は SDK の型を知らず、`app/session/cli.ts` の境界の型だけを使う。
- `node:child_process`(と `child_process`)を import してよいのは `infra/proc/proc.ts` だけ。app と infra の本体で Bun のプロセスの起動(`Bun.spawn`・`Bun.spawnSync`・`Bun.$`)を使わず、infra で `"bun"` を import しない。
- `backend/src/layers.test.ts` がこれを確かめる(層を足す・変えるときは検査も直し、同じファイルの見本のテストで拾うべきものを全部拾うことを確かめる)。import を読み取る `specifiers()` は `backend/src/specifiers.test.ts` にあり、`domain/boundary.test.ts` と共有する(テストのファイルからテストの入ったファイルを import すると、bun がそのテストを import した側でも流すことがあるので、補助はテストを持たない `.test.ts` に置く)。

### 配置と OS の分け方

- infra のコードは `backend/src/infra/<pkg>/<file>.ts`。テストは隣の `<file>.test.ts`。窓口のファイルと import の書き方は [ts-domain](ts-domain.md) の「配置」と同じ。
- `process.platform` で分けるのは infra の中だけ(main・app・domain では分けない)。
- OS を絞るテストは `test.skipIf(process.platform !== "win32")` / `test.skipIf(process.platform === "win32")` で絞る。CI は macOS と Windows の両方で流れる。

### Repository と外部境界

- interface は使う側の `app/<ctx>/` に置き、実装を `infra/*` に置く。実装のクラスには `implements apptask.Git` のように付けて型で確かめる(`export const _check: ... = new Impl(...)` は書かない)。

| interface(app) | 実装 |
|---|---|
| `workspace.Repository` / `task.Repository` / `settings.Repository` / `session.TimelineRepository` | `infra/filestore`(`Store` の `workspaces()` / `tasks()` / `settings()` / `timeline()`) |
| `session.CommandStore`(最後に取れたコマンドの一覧) / `session.Outbox`(溜め置き) | `infra/filestore`(`Store` の `commands()` / `outbox()`) |
| `task.WorkspaceFinder` / `session.AgentStore` / `task.TimelineDeleter` / `task.OutboxDeleter` / `workspace.TaskLister` / `workspace.SettingsReader` | `infra/filestore`(同じ Repository を渡す) |
| `task.Git` | `infra/git`(`Git`。git。デフォルトブランチの問い合わせにだけ gh も使う) |
| `workspace.RepoScanner` | `infra/reposcan`(`Scanner`) |
| `workspace.Dirs` / `task.Dirs` / `settings.Dirs` | `infra/workspacedir`(`Dirs`。置き場所は固定せず、引数で受ける) |
| `session.Adapter` / `session.Process` | `infra/agent/claude`(`ClaudeAdapter`。Agent SDK の `query()`) |
| `task.Stopper` | `app/session`(`session.Manager`) |
| `orchestration.Tasks` / `orchestration.Timeline` / `outcome.Tasks` / `attention.Tasks` | `infra/filestore`(`Store` の `tasks()` / `timeline()`) |
| `orchestration.Spawner` | `app/task`(`task.Service`) |
| `orchestration.Sessions` | `app/session`(`session.Manager`) |
| `orchestration.WsHandlers`(`ws_*` の道具の処理) | `app/orchestration`(`orchestration.Service`。`main/spec.ts` が道具に渡す) |
| `outcome.Git` | `infra/git`(`Git`。差分の量、コミットの件名、push) |
| `outcome.GitHub` | `infra/github`(`GitHub`。本体の origin から GitHub のリポジトリかを決め、gh で PR と CI を調べ、PR を作る) |
| `attention.Notifier` / `attention.Badge` | `main/notifier.ts`(`Notifier` / `DockBadge`。Electrobun の通知と Dock) |
| `app.Publisher` | `main/publisher.ts` の `Publisher` と `app/attention`(`Watcher`)。`main/compose.ts` が `Publishers` で並べて `session.Manager` に渡す |

- 同梱プラグインの設置(`plugin.install`)、ログインシェルの環境変数の取り込み(`shellenv.importEnv`)、CLI の版の確認(`checkVersion`)、使えるコマンドの一覧の取り直し(取れた一覧は `Store` の `commands()` に最後の一覧として残す)、`ghq root`(初回の設定画面の候補にだけ使い、失敗しても続ける)は、起動時に `main/compose.ts` が直接呼ぶ。interface は置かない。エージェントを起動できる最低の版(2.1.295)は、起動時の警告とは別に、`session.Adapter` の `prepare` が起動のたびに確かめる。
- `session.Manager` は、アプリで起動する前に `Adapter.prepare` を呼ぶ。`prepare` は OS ごとの指定(Windows では Git Bash の場所と PowerShell の道具の禁止)を足し、エージェント(ガードの範囲が有る)なら worktree を動かす道具を禁じて、claude の版を確かめる。だめなら `ConflictError`。
- JSON の形(非公開の `xxxRow`)は `infra/filestore` に閉じ込め、読むときに `newXxx` / `parseXxx` で検証してドメインの型に戻す。`app` / `main` に `xxxRow` を出さない。
- ディレクトリの操作(存在確認・削除)は app で直接行わず(app は `node:` を使えない)、`Dirs` を通す。
- 不在は `NotFoundError` で投げる([error-handling](error-handling.md))。

### 配線(DI)

- 配線は `main/compose.ts` の `compose` の手書きのコンストラクタ注入だけで行う(`new Service({ ... })` / `new Manager({ ... })` に Repository・infra の実装・Publisher を渡す)。DI コンテナやモジュールのトップレベルの共有の状態は使わない。
- 現在時刻(`now`)と ID の採番(`newTaskID` / `newAgentID`)は関数で注入し、テストで固定できるようにする([ts-app](ts-app.md) の「サービスと `Deps`」)。

### 非同期と `signal`

- I/O を伴うメソッドは `Promise` を返し、最後の引数に `signal?: AbortSignal` を取る。受けた `signal` は、流すコマンドの `run` まで渡す。
- 呼ぶ側(app)との取り決め:
  - 取り消し(時間切れでないもの)は、包まずに `signal.reason` で投げる。
  - 例外: `git` の push は取り消しも時間切れも `ConflictError` に包み、`cause` に `reason` を持つ。`gh` の時間切れは「タイムアウト」を理由にした `ConflictError`。ログインシェル(shellenv)の時間切れは `timed out after Ns` の素の `Error`。
  - 内側で付けた上限の時間切れ(`git.fetch` の 60 秒など)は、包まずに `name` が `"TimeoutError"` の `reason` のまま出る。app は取り消しをエラーの `name` ではなく、自分が渡した外の `signal?.aborted` で見分ける。
- 取り消しを伝えたくない呼び出しは、`signal` を渡さない。

### エラーの包み方

- domain のエラー(`ValidationError` / `NotFoundError` / `ConflictError`)に包む場所と文は [error-handling](error-handling.md) の infra の項に従う。
- domain のエラーでないものに前置きを付けるときは、素の `Error` に `message` を `前置き: ${元の message}`、元のエラーを `{ cause }` で持つ。
- 壊れた保存データのエラーは、`NotFoundError` と取り違えない形(素の `Error` に `cause` で持つ)にする。`instanceof NotFoundError` で一致させない。

### ログ

- ログは `console.warn` / `console.error` に書き、2 つめの引数にオブジェクトでキーを添える(`{ dir, err }` など。reposcan は `error`。エラーの値は `message(e)` の文)。`console` をログのファイルへ流すのは `main/log.ts`([ts-main](ts-main.md))。

### 文字列

- 空白の除去・小文字化・大文字と小文字を区別しない比較・並べ替えは `domain/strings.ts` を使う([ts-domain](ts-domain.md) の「文字数」)。JS の `trim()` / `toLowerCase()` / `sort()` の既定の比較を使わない(ASCII だけと決まっているところを除く)。
- エラーの文の中の引用は `domain/errors.ts` の `quote`。

### 保存の形式と原子的な書き込み

- 保存するファイルは JSON(`state.json`、`commands.json`、`events/*.jsonl`、溜め置き)で、行の形は `infra/filestore` の `xxxRow` の `type` にする。`xxxRow` は `infra/filestore` の外に出さない。読むときは domain の `newXxx` / `parseXxx` で検証して戻す。
- 前の版からの移行は持たない。
- トランザクションの仕組み(`TxRunner` のようなもの)は置かない。アプリは 1 プロセスで、`infra/filestore` の `Store` が読み書きを 1 本の Promise の列で直列にする。書き込みは一時ファイルに書いてから rename で置き換える(途中で落ちても前の中身が残る。rename に失敗したら一時ファイルを消す)。
- 置き場所は `infra/config` の `appSupportDir()` / `logDir()`(ディレクトリの名前は `dev.kukv.tsumugi`)。Electrobun の API は infra で呼ばない。

### テスト

- テストの形は [ts-domain](ts-domain.md) の「テスト」と同じ。
- 一時ディレクトリは `mkdtempSync(path.join(tmpdir(), "tsumugi-<pkg>-"))` で作り、`afterEach` か `finally` で消す。環境変数を変えるテストは、最初に変える前の値を覚えて `afterEach` で戻す(無かったものは `delete` する)。
- 環境や OS によってテストを飛ばすときは、ファイルを読み込むときに試して(シンボリックリンクを作れるか、読めないディレクトリを作れるかなど)、`test.skipIf(...)` で飛ばす。テストの中で `return` して抜けない(通ったように見えるため)。試しに作ったものは、作るのに失敗したときも投げずに消す。
- 外のコマンドを使うテストで、Mac でも Windows でも流したいものは、`process.execPath`(テストを流している bun)に `-e` で JS を渡す。`sh` と `cmd.exe` を使わない。
- テストで外のコマンドを差し替えるところ(`gh`)は、実行の関数をコンストラクタで受ける。git は一時ディレクトリに本物のリポを作って確かめる。

## Why

- 関心の分離: ビジネスロジックは domain、手順は app、I/O は infra、画面との境界の都合は main に置くと、どこを読めば何が分かるかが一定になる。
- 逆向きの依存を許すと、テストで差し替えられなくなり、層の独立性が崩れる。interface を使う側(app)に置くのはそのため。app が infra や node に依存すると、テストで差し替えられなくなる。infra が app の値に依存すると、層の向きが崩れる。
- 書き手が 1 プロセスだけなので、読み書きを直列にし rename で置き換えれば、トランザクションの仕組みを持たなくても途中の状態は残らない。

## How to apply

✅ `const { code, stdout, stderr } = await run("git", ["-C", repoDir.toString(), "fetch", "origin"], { signal })` / `class Git implements apptask.Git` / `import type * as apptask from "../../app/task/git"` / `test.skipIf(process.platform !== "win32")("...", ...)`
❌ `spawn("git ...", { shell: true })` / `execSync(...)` / `Bun.spawn(...)` を infra の各所で呼ぶ / app で `process.platform` を見る / app から `infra/filestore` を import する / main から `infra/git` を直接呼んでサービスを飛ばす / infra から `import { Service } from "../../app/task/service"` / 壊れた行のエラーを `NotFoundError` で投げる

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.2〜6.6 節 / [docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md](../../docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md) 5.1 節・5.3 節
- rule: [ts-domain](ts-domain.md) / [ts-app](ts-app.md) / [ts-main](ts-main.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-3-infra.md)
