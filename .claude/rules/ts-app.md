---
paths: ["backend/src/app/**/*.ts"]
---

# TS App

`backend/src/app` は Go の `internal/app`(ユースケースのサービスと、その境界の型)を TS に移したもの。層と依存の向きは [ts-infra](ts-infra.md) の「層」、名前・エラー・不在・値オブジェクトの扱いは [ts-domain](ts-domain.md)、非同期と `signal` は [ts-infra](ts-infra.md) の「非同期と `signal`」に従う。ここには app に固有の書き方だけを置く。

## Rule

### 置き場所

- Go の `internal/app/<ctx>/<file>.go` → `backend/src/app/<ctx>/<file>.ts`。サービスのクラスは、Go と同じファイル(`settings/service.go` → `settings/service.ts`)に、段階 3 で置いた境界の `interface` と並べて置く。テストは隣の `<file>.test.ts`。
- Go の `internal/app/events.go` → `app/events.ts`、`internal/app/apptest` → `app/apptest/recorder.ts`。app の中だけで使う補助は `app/internal/`(`serial.ts`)。
- Go の `<ctx>test` パッケージのフェイク(`workspacetest`、`outcometest`)は `app/<ctx>/<ctx>test/fake.ts` に置く。`recorder.ts` と同じく、テストを持たない `.ts` にし(`.test.ts` にすると bun が import した側でもテストを流すことがある)、テストのファイルからだけ import する。app と domain だけを import するので層の検査は通る。

### サービスと `Deps`

- Go の `NewService(...)` はクラスのコンストラクタにし、引数は 1 つの `Deps` で受ける(`new workspace.Service({ repo, dirs, repos, st, ts })`)。`Deps` のフィールドの名前は Go の `Service` のフィールドの名前の先頭を小文字にしたもの(Go がもともと `Deps` を持つ `outcome` は、その `Deps` のフィールド: `{ tasks, git, gitHub }`)。`Deps` は `readonly` のフィールドの `type` にし、サービスは `private readonly` で持つ。
- 時刻と ID の採番は Go と同じく `Deps` で受ける(`now` など)。app で `Date.now()`・`setTimeout` の既定の時計・`process.platform` に頼る判定を書かない。待ちの上限は引数で受ける。
- Go の `ctx` を取るメソッドは `Promise` を返し、最後の引数に `signal?: AbortSignal` を取って、境界の型の呼び出しへそのまま渡す。

### エラー

- Go のパッケージの変数のエラー(`errNoBranch = fmt.Errorf("%w: まだブランチがありません", domain.ErrConflict)`)は、理由の文字列の定数にして、投げるたびに `new ConflictError(理由)` を作る。外のパッケージが `errors.Is` で比べていないものは export しない。テストは `instanceof` と `message` の全文で比べる。
- 境界の型が投げたものは、Go が包まずに返していたところでは包まずに投げ直す(`await` をそのまま通す)。
- domain の種類でない目印のエラー(Go の `session.ErrQueued`)は、`app/<ctx>/errors.ts` に `Error` の子のクラスで置く(`app/session/errors.ts` の `QueuedError`)。Go の `fmt.Errorf("%w: %w", ErrQueued, err)` は `new QueuedError({ cause: err })`。呼ぶ側は `instanceof` で見分け、包まれていることがあるところでは `cause` をたどる関数(`isQueued(e)`。Go の `errors.Is`)で見分ける。
- Go から変えたところ: `session.Manager` は `stopAll` のあと、`ensureStarted` で起動を `ConflictError`(「アプリを終えています」)で断る。Go は終えるときに ws のソケットを先に閉じて道具からの起動を止めたが、TS の道具はアプリの中で動くため(`deliver` は記録して溜めてから `QueuedError` になる)。
- Go から変えたところ: `session.Manager.killAll` は、片づけ(`stopAll`)が上限の 10 秒に当たったときに、動いている claude を子孫ごと同期で止める(`Process.kill`)。TS は片づけを上限で打ち切って終えるので、POSIX の `detached` のグループと Windows の木(Job Object を使わない)がアプリのあとに残らないようにするため。
- 束ねられていることがあるエラー(`app/internal/errors.ts` の `joinErrors` が作る `AggregateError`。Go の `errors.Join`)の種類を見分けるときは、一番上の `instanceof` に頼らず、`isQueued` と同じ考えで `cause` と `AggregateError.errors` を深さ優先でたどる(Go の `errors.Is` / `errors.As` は Join の中も見る)。段階 6 の画面へのエラーの変換は、Go の `desktop/errors.go` と同じく `NeedBaseError` と `FetchFailedError` を `ConflictError` より先に調べる(どちらも Go では `domain.ErrConflict` を `Unwrap` する)。

### 戻り値

- Go が複数の値を返し、そのどれかがゼロ値になりうるもの(`outcome.Service.PullRequest` の `(PullRequest, Presence, error)`)は、名前の付いたフィールドの `type` で返し、ゼロ値になりうる値は `Maybe<T>` で持つ(`{ pr: Maybe<PullRequest>; presence: Presence }`)。
- Go の `(bool, error)` のような 1 つの値は、その値の `Promise` で返す(`close` の `dirKept` は `Promise<boolean>`)。

### イベント

- `app/events.ts` の `Event` は `type` で見分ける判別共用体で、`type` の値は Go の型の名前(`"AgentEventAppended"`・`"AgentStatusChanged"`・`"TaskChanged"`)。フィールドは Go のフィールドの先頭を小文字にしたもの。`Event` を受け取る側は `e.type` で分ける(domain の区分と違い、述語の関数は置かない)。
- `Publisher.publish` は保存が成功した後にだけ呼ぶ。複数の発行先は `Publishers` で束ねる。

### 順番待ち(`Serial`)

- Go の `sync.Mutex` は `app/internal/serial.ts` の `Serial` で表す。`run(fn)` は前の仕事が終わってから `fn` を始め、`fn` の結果を返す。`fn` が投げても、次の仕事は動く(投げたものはその `run` の呼び出しにだけ返る)。
- Go がロックを持ったまま待っていたところは `run` の中で待ち、ロックを外して待っていたところは `run` の外で待つ。Go のコメントにある「ロックの順序」を変えない。
- ロックの順序: Go の「op を取ってから mu を取る」(`session.Manager` の「取る順は op → mu」)は `op.run(async () => { … await mu.run(async () => { … }) … })` と書く。違う `Serial` を入れ子にするのは、Go のコメントに書かれた順でだけよい。逆の順(`mu.run` の中で `op.run` を `await` する)は書かない。
- 同じ `Serial` の `run` の中で、その `Serial` の `run` を `await` しない。外の仕事が終わるのを中の仕事が待ち、中の仕事を外の仕事が待つので、二度と決まらない(Go で同じロックを 2 回取るのと同じ)。例外も時間切れも出ず、黙って止まるだけなので、テストでも気付きにくい。
- 「ロックを持って呼ぶ」補助は、持っているのと同じ `Serial` の `run` を呼ばない。呼ぶ側の `run` の中で呼ばれる前提で書く。ほかのロックは、Go のコメントに書かれた順で自分で取る。
  - 「op を持って呼ぶ」補助(`session.Manager` の `startAndFlush`(`advance` と `submit` を通して。`record` を呼ぶのは `send`・`deliver`・`enqueue`・`restartLost`)・`ensureStarted`・`resolve`・`stop`・`requeueLost`)は `op.run` を呼ばないが、中で `mu.run` を取る(Go も中で `e.mu.Lock()` を取る)。
  - 「e.mu を持って呼ぶ」補助(`recordLocked`・`setStatusLocked`)は `mu.run` を呼ばない。名前の `Locked` は残す。
- `Serial` を使わずに同期で書いてよいのは、そのロックのどの区間も待たない(どこでも `await` が要らない)ときだけ。`session.Manager` の `Manager.mu`(`entry` の引き当て・`StopAll` の写し取り・`isClosing`)はどれも待たないので、同期のまま書く。
- そのロックに 1 つでも待つ区間があるなら、待たない区間も `run` を通す。同期の区間は割り込まれないが、同じロックを持って `await` している別の区間の途中に入り込める。例: `entry.mu` で、`handle` が `Timeline.append(turn_end)` を待っているあいだに、同期の `advance` が状態を working に進め、そのあと `handle` が idle で上書きする(Go では `handle` が mu を持っているので `advance` は待たされる)。`entry.mu` の区間のうち、状態を書くもの・状態を見て次にすることを決めるもの(`advance`・`isRetired`・`waiting`・`Retire` の `retired = true`・`Reinstate` など)は、待たなくても `mu.run` を通す。
- 例外: `Manager.killAll` は `op` も `mu` も取らずに、各 `Entry` の `proc` を同期で読んで `kill()` を呼ぶ。片づけが上限に当たったときに呼ぶもので、そのときは `op` が詰まっている(`stop` が終わらない)前提なので待てない。このあとアプリはすぐ終えるので、状態は書かない。
- 状態を読んで返すだけ(読んだ値で次にすることを決めない)のものは、同期のままでよい。最後に確定した値が見える。Go の `Manager.Status`(`currentStatus` は mu の中で `status` を読むだけ)は TS でも同期のメソッドにする。
- `await` を挟んで持たれるロック(`run` の中で待つ区間のある `Serial`)を取るメソッドと、何かの終わりを待つメソッドは、Go で同期でも TS では `Promise` を返す。`Manager.Reinstate`(op を取る。op は起動と停止を挟んで持ち続けるので、空くのを待つ)と `Manager.StopAll`(全部の停止の終わりを待つ)は `Promise<void>` にする。そのため、これを呼ぶ境界の型も `Promise` を返す: Go の `task.Stopper.Reinstate(id)`(`internal/app/task/service.go`)は、TS の `Stopper` で `reinstate(id): Promise<void>` にする(T2 で定める)。
- `run` の中から投げっぱなしにした仕事(`await` しないもの)は、同じ `Serial` の `run` を呼んでよい。外の `run` が終わってから動くだけで、待ち合わない。ただし、外の `run` があとでその仕事の終わりを待つなら、その仕事は外と同じ `Serial` を取らない。例: `stop` は op を持ったまま pump の終わり(`done`)を待つので、pump は op を取らず mu だけを取る(Go の「pump は mu だけを取り、op は取らない」)。`exited` が投げっぱなしにする `restartLost` は op を取るが、`stop` が待つのは pump の終わりだけなので詰まらない。
- Go の `Lock` は空いていればその場で取れるが、`run` は空いていても `fn` を次のマイクロタスクで始める。`run` を呼んだ側の続きの同期の処理が、`fn` より先に動く。`run` の前後の同期の処理の順に頼らない。

### 投げっぱなしの Promise

- Go の `go f()` は `void f().catch((e) => console.error("…", { …, err: e instanceof Error ? e.message : String(e) }))` にする。文とキーは Go の `slog` と同じ([ts-infra](ts-infra.md) の「ログ」)。捕まえ損ねた rejection を残さない。app は infra の `proc.message` を import できないので、エラーの文は同じ式で取り出す(`orchestration/tools.ts` と同じ)。

### テスト

- Go のテストの訳し方は [ts-domain](ts-domain.md) の「テスト」と同じ(`func TestXxx` 1 つに `describe("TestXxx")` 1 つ)。Go の `errors.Is(err, X)` で、`X` が境界の型のフェイクが返したものなら `rejects.toBe(X)`、domain の種類なら `rejects.toBeInstanceOf(ConflictError)`。
- 投げっぱなしの仕事が終わるのを待つときは、`Recorder.waitFor(pred, timeoutMs)` で、終わりを表すイベントが届くまで待つ。`waitFor` はもう届いたイベントからも探し、上限までに来なければ、届いたイベントの種類を添えて投げる。固定の `sleep` で待たない。
- 「呼び出しが増えない」ことを確かめるために `setImmediate` を 1 回待って流し切る(`apptest/settle.ts` の `settle`)のは、フェイクがマイクロタスクだけで決まるときに限る。タイマーや I/O を使うフェイクでは流し切れないので、`waitFor` で待つ。
- 順番の決まりを確かめるテストは、仕事の中で `await` を挟み、`await` せずに並べて呼ぶ(実際に割り込みうる形で確かめる)。

## Why

- サービスを Go と同じファイルに置き、`Deps` の名前を Go のフィールドにそろえると、Go と並べて読み比べられる。
- JS は 1 本のスレッドでも `await` のたびに別の仕事が割り込むので、Go がロックで守っていた「読んでから書くまで」を守るには順番待ちが要る。ロックの中と外を Go のまま写さないと、取り合いや待ち合いが起きる。
- 捕まえ損ねた rejection は bun を落とすか、黙って消える。どちらも Go の `go f()` と振る舞いが違う。
- 固定の `sleep` で待つテストは、遅い CI(Windows)で落ち、速い所では無駄に待つ。

## How to apply

✅ `new outcome.Service({ tasks, git, gitHub })` / `throw new ConflictError(errNoBranch)` / `serial.run(async () => { … })` / `void this.pump(id).catch((e) => console.error("…", { agent: id.toString(), err: e instanceof Error ? e.message : String(e) }))` / `await rec.waitFor((e) => e.type === "AgentStatusChanged" && agent.isIdle(e.status), 1000)`
❌ `new Service(r, d)`(引数を並べる) / `export const errNoBranch = new ConflictError(…)` を投げ回す / `void this.pump(id)`(catch なし) / `await Bun.sleep(50)` で投げっぱなしの仕事を待つ / app で `Date.now()` を直に呼ぶ

## 関連

- rule: [ts-infra](ts-infra.md) / [ts-domain](ts-domain.md) / [go-architecture](go-architecture.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-5-app.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-5-app.md)
