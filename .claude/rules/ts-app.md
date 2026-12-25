---
paths: ["backend/src/app/**/*.ts"]
---

# TS App

`backend/src/app` はユースケースのサービスと、その境界の型。層と依存の向き、Repository と外部境界は [ts-infra](ts-infra.md) の「層と依存方向」「Repository と外部境界」、名前・エラー・不在・値オブジェクトの扱いは [ts-domain](ts-domain.md)、非同期と `signal` は [ts-infra](ts-infra.md) の「非同期と `signal`」に従う。ここには app に固有の書き方だけを置く。

## Rule

### 置き場所

- `backend/src/app/<ctx>/<file>.ts`。サービスのクラスは `<ctx>/service.ts` に、境界の `interface` と並べて置く。テストは隣の `<file>.test.ts`。
- イベントは `app/events.ts`、イベントを記録するテストの補助は `app/apptest/recorder.ts`。app の中だけで使う補助は `app/internal/`(`serial.ts`)。
- 境界の型のフェイク(`workspacetest`、`outcometest` など)は `app/<ctx>/<ctx>test/fake.ts` に置く。`recorder.ts` と同じく、テストを持たない `.ts` にし(`.test.ts` にすると bun が import した側でもテストを流すことがある)、テストのファイルからだけ import する。app と domain だけを import するので層の検査は通る。

### Service と Manager

- Service は薄い orchestration に留める。Repository で集約を読む → 集約のメソッドを呼ぶ → 保存する → イベントを発行する。
- エージェントのプロセスは `session.Manager` が持つ(起動・停止・許可確認の待ち・状態の更新)。状態の遷移の規則は `agent.next`(domain)に置き、Manager はそれを呼ぶだけにする。
- 判定・計算・状態遷移は集約と値オブジェクトに置く([ts-domain](ts-domain.md))。Service / Manager に `if` でビジネス判定を書かない。
- 公開メソッドの引数・戻り値は値オブジェクトと集約で表す(例外は [ts-domain](ts-domain.md) の「値オブジェクト」)。区分の判定は区分の述語の関数で書き、Service / main / infra で区分の定数と `===` で比べない。
- トランザクションの仕組みは置かない([ts-infra](ts-infra.md) の「保存の形式と原子的な書き込み」)。同じエージェントへの操作は `session.Manager` がエージェントごとの順番待ち(`Serial`)で直列にする。

### サービスと `Deps`

- サービスはクラスにし、コンストラクタの引数は 1 つの `Deps` で受ける(`new workspace.Service({ repo, dirs, repos, st, ts })`)。`Deps` は `readonly` のフィールドの `type` にし、サービスは `private readonly` で持つ。
- 時刻と ID の採番は `Deps` で受ける(`now`、`newTaskID`、`newAgentID`)。app で `Date.now()`・`setTimeout` の既定の時計・`process.platform` に頼る判定を書かない。待ちの上限は引数で受ける。
- I/O を伴うメソッドは `Promise` を返し、最後の引数に `signal?: AbortSignal` を取って、境界の型の呼び出しへそのまま渡す。

### エラー

- 決まった文言のエラー(`errNoBranch`)は、理由の文字列の定数にして、投げるたびに `new ConflictError(理由)` を作る。外のパッケージが見分けに使わないものは export しない。テストは `instanceof` と `message` の全文で比べる。
- 境界の型が投げたものは、包まずに投げ直す(`await` をそのまま通す)。包み直してよい例外は [error-handling](error-handling.md) に挙げたものだけ。
- domain の種類でない目印のエラーは、`app/<ctx>/errors.ts` に `Error` の子のクラスで置く(`app/session/errors.ts` の `QueuedError`)。理由を添えるときは `new QueuedError({ cause: err })`。呼ぶ側は `instanceof` で見分け、包まれていることがあるところでは `cause` をたどる関数(`isQueued(e)`)で見分ける。
- `session.Manager` は `stopAll` のあと、`ensureStarted` で起動を `ConflictError`(「アプリを終えています」)で断る。道具はアプリの中で動くので、終える途中に届いた道具の呼び出しで claude を起動し直さないため(`deliver` は記録して溜めてから `QueuedError` になる)。
- `session.Manager.killAll` は、片づけ(`stopAll`)が上限の 10 秒に当たったときに、動いている claude を子孫ごと同期で止める(`Process.kill`)。片づけを上限で打ち切って終えるので、POSIX の `detached` のグループと Windows の木(Job Object を使わない)がアプリのあとに残らないようにするため。
- 束ねられていることがあるエラー(`app/internal/errors.ts` の `joinErrors` が作る `AggregateError`)の種類を見分けるときは、一番上の `instanceof` に頼らず、`isQueued` と同じ考えで `cause` と `AggregateError.errors` を深さ優先でたどる(`domain/errors.ts` の `findError`)。画面へのエラーの変換は、`NeedBaseError` と `FetchFailedError` を `ConflictError` より先に調べる(どちらも `ConflictError` の子)。

### 戻り値

- 複数の値を返し、そのどれかが無いことがあるもの(`outcome.Service` の `pullRequest`)は、名前の付いたフィールドの `type` で返し、無いことがある値は `Maybe<T>` で持つ(`{ pr: Maybe<PullRequest>; presence: Presence }`)。
- 1 つの値は、その値の `Promise` で返す(`close` の `dirKept` は `Promise<boolean>`)。

### イベント

- `app/events.ts` の `Event` は `type` で見分ける判別共用体(`"AgentEventAppended"`・`"AgentStatusChanged"`・`"TaskChanged"`)。`Event` を受け取る側は `e.type` で分ける(domain の区分と違い、述語の関数は置かない)。
- `Publisher.publish` は **保存が成功した後にだけ** 呼ぶ。保存に失敗したら発行しない。複数の発行先は `Publishers` で束ねる。
- 新しい種類を足すときは、`main/publisher.ts` のメッセージ(`rpc/schema.ts` の `webview.messages`)と画面の無効化([web-architecture](web-architecture.md))も合わせて足す。

### 順番待ち(`Serial`)

- 読んでから書くまでを他の仕事と取り合わないところは `app/internal/serial.ts` の `Serial` で守る。`run(fn)` は前の仕事が終わってから `fn` を始め、`fn` の結果を返す。`fn` が投げても、次の仕事は動く(投げたものはその `run` の呼び出しにだけ返る)。
- ロックの順序は、コードのコメントに書かれたとおりにする。`session.Manager` の「取る順は op → mu」は `op.run(async () => { … await mu.run(async () => { … }) … })` と書く。違う `Serial` を入れ子にするのは、コメントに書かれた順でだけよい。逆の順(`mu.run` の中で `op.run` を `await` する)は書かない。
- 同じ `Serial` の `run` の中で、その `Serial` の `run` を `await` しない。外の仕事が終わるのを中の仕事が待ち、中の仕事を外の仕事が待つので、二度と決まらない。例外も時間切れも出ず、黙って止まるだけなので、テストでも気付きにくい。
- 「ロックを持って呼ぶ」補助は、持っているのと同じ `Serial` の `run` を呼ばない。呼ぶ側の `run` の中で呼ばれる前提で書く。ほかのロックは、コメントに書かれた順で自分で取る。
  - 「op を持って呼ぶ」補助(`session.Manager` の `startAndFlush`(`advance` と `submit` を通して。`record` を呼ぶのは `send`・`deliver`・`enqueue`・`restartLost`)・`ensureStarted`・`resolve`・`stop`・`requeueLost`)は `op.run` を呼ばないが、中で `mu.run` を取る。
  - 「e.mu を持って呼ぶ」補助(`recordLocked`・`setStatusLocked`)は `mu.run` を呼ばない。名前の `Locked` は残す。
- `Serial` を使わずに同期で書いてよいのは、そのロックのどの区間も待たない(どこでも `await` が要らない)ときだけ。`session.Manager` の `Manager.mu`(`entry` の引き当て・`stopAll` の写し取り・`isClosing`)はどれも待たないので、同期のまま書く。
- そのロックに 1 つでも待つ区間があるなら、待たない区間も `run` を通す。同期の区間は割り込まれないが、同じロックを持って `await` している別の区間の途中に入り込める。例: `entry.mu` で、`handle` が `Timeline.append(turn_end)` を待っているあいだに、同期の `advance` が状態を working に進め、そのあと `handle` が idle で上書きする。`entry.mu` の区間のうち、状態を書くもの・状態を見て次にすることを決めるもの(`advance`・`isRetired`・`waiting`・`retire` の `retired = true`・`reinstate` など)は、待たなくても `mu.run` を通す。
- 例外: `Manager.killAll` は `op` も `mu` も取らずに、各 `Entry` の `proc` を同期で読んで `kill()` を呼ぶ。片づけが上限に当たったときに呼ぶもので、そのときは `op` が詰まっている(`stop` が終わらない)前提なので待てない。このあとアプリはすぐ終えるので、状態は書かない。
- 状態を読んで返すだけ(読んだ値で次にすることを決めない)のものは、同期のままでよい。最後に確定した値が見える(`Manager.status`)。
- `await` を挟んで持たれるロック(`run` の中で待つ区間のある `Serial`)を取るメソッドと、何かの終わりを待つメソッドは `Promise` を返す。`Manager.reinstate`(op を取る。op は起動と停止を挟んで持ち続けるので、空くのを待つ)と `Manager.stopAll`(全部の停止の終わりを待つ)は `Promise<void>`。これを呼ぶ境界の型も `Promise` を返す(`task.Stopper` の `reinstate(id): Promise<void>`)。
- `run` の中から投げっぱなしにした仕事(`await` しないもの)は、同じ `Serial` の `run` を呼んでよい。外の `run` が終わってから動くだけで、待ち合わない。ただし、外の `run` があとでその仕事の終わりを待つなら、その仕事は外と同じ `Serial` を取らない。例: `stop` は op を持ったまま pump の終わり(`done`)を待つので、pump は op を取らず mu だけを取る。`exited` が投げっぱなしにする `restartLost` は op を取るが、`stop` が待つのは pump の終わりだけなので詰まらない。
- `run` は空いていても `fn` を次のマイクロタスクで始める。`run` を呼んだ側の続きの同期の処理が、`fn` より先に動く。`run` の前後の同期の処理の順に頼らない。

### 投げっぱなしの Promise

- 待たない仕事は `void f().catch((e) => console.error("…", { …, err: e instanceof Error ? e.message : String(e) }))` にする。ログの書き方は [ts-infra](ts-infra.md) の「ログ」。捕まえ損ねた rejection を残さない。app は infra の `proc.message` を import できないので、エラーの文は同じ式で取り出す(`orchestration/tools.ts` と同じ)。

### テスト

- テストの形は [ts-domain](ts-domain.md) の「テスト」と同じ。投げたものが境界の型のフェイクが返したものなら `rejects.toBe(X)`、domain の種類なら `rejects.toBeInstanceOf(ConflictError)` で確かめる。
- 投げっぱなしの仕事が終わるのを待つときは、`Recorder.waitFor(pred, timeoutMs)` で、終わりを表すイベントが届くまで待つ。`waitFor` はもう届いたイベントからも探し、上限までに来なければ、届いたイベントの種類を添えて投げる。固定の `sleep` で待たない。
- 「呼び出しが増えない」ことを確かめるために `setImmediate` を 1 回待って流し切る(`apptest/settle.ts` の `settle`)のは、フェイクがマイクロタスクだけで決まるときに限る。タイマーや I/O を使うフェイクでは流し切れないので、`waitFor` で待つ。
- 順番の決まりを確かめるテストは、仕事の中で `await` を挟み、`await` せずに並べて呼ぶ(実際に割り込みうる形で確かめる)。

## Why

- Service にロジックを書くと、ロジックが Service と domain に二重化し、domain がデータの写しになる。
- 保存の前に発行すると、画面がイベントを受けて取り直したときに、まだ無い(あるいは保存に失敗した)記録を探すことになる。
- JS は 1 本のスレッドでも `await` のたびに別の仕事が割り込むので、「読んでから書くまで」を守るには順番待ちが要る。ロックの中で待つか外で待つかを取り違えると、取り合いや待ち合いが起きる。
- 捕まえ損ねた rejection は bun を落とすか、黙って消える。
- 固定の `sleep` で待つテストは、遅い CI(Windows)で落ち、速い所では無駄に待つ。

## How to apply

✅ プロセスから届いたイベントを保存してから発行する(`await this.deps.timeline.append(id, ev, signal)` のあとで `publisher.publish({ type: "AgentEventAppended", … })`)/ 遷移の規則は `agent.next(cur, ev.kind, pending)` に任せる / `new outcome.Service({ tasks, git, gitHub })` / `throw new ConflictError(errNoBranch)` / `serial.run(async () => { … })` / `void this.pump(id).catch((e) => console.error("…", { agent: id.toString(), err: e instanceof Error ? e.message : String(e) }))` / `await rec.waitFor((e) => e.type === "AgentStatusChanged" && agent.isIdle(e.status), 1000)`
❌ `append` の前に `publish` する / Manager で `if (st === agent.statusWaiting)` のように判定する / `new Service(r, d)`(引数を並べる) / `export const errNoBranch = new ConflictError(…)` を投げ回す / `void this.pump(id)`(catch なし) / `await Bun.sleep(50)` で投げっぱなしの仕事を待つ / app で `Date.now()` を直に呼ぶ

## 関連

- rule: [ts-infra](ts-infra.md) / [ts-domain](ts-domain.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-5-app.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-5-app.md)
