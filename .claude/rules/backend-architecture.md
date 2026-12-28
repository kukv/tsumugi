---
paths:
  - "backend/src/**/*.ts"
---

# バックエンドの層と書き方

## Rule

### 層と依存の向き

```
main(入口。配線・窓・RPC の受け手・画面向けの変換)
  ▼
app(ユースケース。Service と session.Manager(セッションの登録簿)、境界の interface、Event と Publisher)
  ▲
infra(外に触れる実装)

domain(集約・値オブジェクト・ドメインエラー)← どの層からも読んでよい
rpc(画面との契約の型)← main と frontend が読む
```

- 依存は `main → app ← infra`。domain は何にも依存しない。横の依存と逆向きの依存は禁止。
- app が import してよいのは `app` と `domain` だけ(`node:` と npm も使わない)。
- infra が app を読むのは、文の全体が型だけの `import type`/`export type` だけ(`import { type X }` は値の import とみなす)。`bun:` は使わない。
- `main/` を読むのは `main/` だけ。`rpc/` は外を何も読まない。画面が backend から読むのは `rpc/` の型だけ。
- `electrobun` を読むのは `main/electrobun.ts` と `main/index.ts` だけ。この 2 つは結ぶだけにして判断を置かず、ほかは interface で受けてテストする。
- Agent SDK を読むのは `infra/agent/claude/` だけ、`zod` を読むのは `infra/agent/claude/` と `infra/filestore/` だけ(どちらも型だけでも)。app は `app/session/cli.ts` の境界の型を使う。
- `node:child_process` を読むのは `infra/proc/proc.ts` だけ。`Bun.spawn`・`Bun.spawnSync`・`Bun.$` は使わず、infra で `"bun"` を import しない。
- `process.platform` で分けるのは infra の中だけ。
- import の決まりは `backend/src/layers.test.ts` が確かめる。確かめを変えたら、同じファイルの見本のテストがまだ全部を捕まえることを見る。

### 境界の型と保存

- interface は使う側の `app/<ctx>/` に置き、infra の実装に `implements` を付けて型で確かめる。
- 保存の形は zod のスキーマ 1 つで決め、型は `z.infer` で得る。
- 保存の形は `infra/filestore` の外に出さない。domain の型とは変換でつなぎ、読むときは domain の `newXxx`/`parseXxx` で確かめて戻す。
- 今ある保存データをそのまま読めるようにし、今ある項目の、書き出す JSON での名前・順・省き方を変えない。
- ディレクトリの操作は app で直にせず、`Dirs` を通す。
- トランザクションの仕組みは置かない。`Store` は読み書きを 1 本の Promise の鎖で並べ、一時ファイルに書いてから rename で置き換え、rename に失敗したら一時ファイルを消す。

### 配線

- 配線は `main/core.ts`(コア)と `main/compose.ts`(コアに手元の画面をつなぐ)の、手で書いたコンストラクタ注入だけ。DI コンテナも、モジュールの一番外の共有の状態も持たない。
- コアは窓も、つながっている画面の数も知らない。`main/core.ts` は、手元の画面のファイル(窓、通知、メニュー、`main/desktop.ts` など)を、たどっても読まない。
- `now`・`newTaskID`・`newAgentID` は注入する。app は `Date.now()`・既定の時計・`process.platform` に頼らず、待ちの上限は引数で受ける。
- 利用者の環境(ログ・ログインシェル・状態の置き場所・`ghq root`・claude)は `System` で受け、本物は `realSystem()`。状態の置き場所は `appSupportDir()` で、`Utils.paths.userData` は使わない。

### Service と Manager

- Service は薄い orchestration: 集約を読む → 集約のメソッドを呼ぶ → 保存する → 発行する。
- Service と Manager に業務の `if` を書かない。判定と計算は集約と値オブジェクトに置き、エージェントの状態の遷移は `agent.next` に任せる。
- サービスはクラスにし、コンストラクタは `readonly` のフィールドの `Deps` を 1 つ受ける。
- domain の種類でない目印のエラー(`QueuedError`)は `app/<ctx>/errors.ts` に `Error` の子で置く。境界の型が投げたものは包まずに投げ直し、包んでよい例外は [error-handling](error-handling.md) の「包み直し」に従う。
- `stopAll` のあとの `ensureStarted` は `ConflictError` で断る。終える途中に届いた道具の呼び出しで claude を起こさない。

### 型と書き方

- ID・名前・パスのように、確かめる決まりがあるか、取り違えると困る値は、公開 API の引数と戻り値(一覧の要素も)で値オブジェクトにする。ほかの値と、CLI・git・GitHub・プロセスとの間の値は、素の `string`/`number` でよい。
- 区分、判別共用体、使われないコードの決まりは [typescript](typescript.md) が持つ。
- 空白・小文字化・比べ方・並べ替えは `domain/strings.ts` の助けを使い、JS の `trim`/`toLowerCase`/`sort`/`localeCompare` を使わない(ASCII だけの所は JS でよい)。助けを写さない。
- エラーの文の引用は `quote`。`JSON.stringify` は逃がし方がずれるので使わない。

### 非同期と `signal`

- I/O のメソッドは `Promise` を返し、最後に `signal?: AbortSignal` を受けて、流すコマンドの `run` まで渡す。取り消しを伝えたくない呼び出しには渡さない。
- 取り消し(時間切れでないもの)は `signal.reason` を包まずに投げる。内側で付けた上限の時間切れは、`name` が `"TimeoutError"` の `reason` のまま出る。これと違う包み方をするメソッドは、そのコメントに書く。
- app は取り消しを、自分が渡した `signal?.aborted` で見分ける。エラーの `name` で見分けない。

### イベント

- `app/events.ts` の `Event` は `type` の判別共用体で、受け手は `e.type` で分ける。
- `Publisher.publish` は保存が成功した後にだけ呼ぶ。複数の発行先は `Publishers` で束ねる。
- 新しい種類を足すときは、`main/publisher.ts` のメッセージと画面の無効化([web-architecture](web-architecture.md))も足す。メッセージは ID と種類だけを運ぶ([rpc-api](rpc-api.md))。

### 順番待ち(`Serial`)

- 読んでから書くまでを取り合うところは `app/internal/serial.ts` の `Serial` で守る。
- 同じ `Serial` の `run` の中で、同じ `run` を `await` しない。例外も時間切れも出ず、黙って止まる。投げっぱなしにした仕事は同じ `run` を呼んでよい。
- 違う `Serial` は、コメントに書いた順でだけ入れ子にする(`session.Session` は op → mu)。逆の順にしない。
- ロックを持ったまま呼ぶ関数は、持っているロックの `run` を呼ばない(名前の `Locked` はそのため)。ほかのロックは決めた順で自分で取る。どのメソッドが何を持つかは `app/session/session.ts` のコメントにある。
- Serial なしで同期に書いてよいのは、そのロックのどの区間にも `await` が無いときだけ。1 つでもあれば、待たない区間も、状態を書くか状態を見て次を決めるなら `run` を通す。例: `journal.mu` で `handle` が保存を待つあいだに同期の `advance` が状態を working に進めると、そのあと `handle` が idle で上書きする。
- 読んで返すだけ(読んだ値で次を決めない)なら同期でよい。
- 待つ区間のあるロックを取るメソッドと、何かの終わりを待つメソッドは `Promise` を返す。
- 投げっぱなしの仕事は、呼び出し元があとでその終わりを待つなら、呼び出し元が持つロックを取らない。
- `run` は空いていても `fn` を次のマイクロタスクで始める。`run` の前後の同期の処理の順に頼らない。

### 投げっぱなしとログ

- 待たない仕事は `void f().catch((e) => console.error("…", { …, err }))` にする。処理されない reject を残さない。
- ログは `console.warn`/`console.error` に書き、2 番目の引数に手がかりの object を添える(エラーは文にする)。ログのファイルへ流すのは `main/log.ts`。

### 入口(main)

- 要求の受け手(`main/rpc.ts`)は投げず、どの要求も `Result` で返す。投げたもの(同期でも、`Error` でない値でも)は `errorMarshaler` で包み、marshaler が投げたら `internal` にする。
- `maxRequestTime` は bun と webview の両側で `Infinity`。
- `Shutdown.started` のあとの要求は、サービスを呼ばずに `conflict` で断る。
- Electrobun のコールバック(通知、窓のイベント)から呼ばれるものも投げない。ログに残して捨てる。

### 終わり方

- 片づけ(`main/shutdown.ts`)は `stopAll` → 接続を全部閉じる(それぞれ、見張り → 送り先)、の順で 1 回だけ、上限つきで流す。1 つが投げても残りを流し、reject しない。
- 接続ごとの状態(見ている会話、通知、送り先)は `main/connection.ts` に置き、`Service` に持たせない。
- 上限に当たったら `killAll` で claude を子孫ごと同期で止める。op が詰まっている前提なので、op も mu も取らない(Serial の例外)。
- 画面なしの入口(`main/headless.ts`)は、入力が閉じたら片づけて終わる。標準出力は通信専用で、ログより先に開く。同じ状態に 2 つのプロセスが書かないよう、前のものが終わるまで組み立てない。
- `before-quit` は同期で、片づけを待てない。最初の 1 回を止めて片づけを流し、終わったら `quit` で改めて終える。片づけの途中の `before-quit` も止める。

## Why

- 層で置き場所を決めると読む所が一定になる。逆向きの依存はテストの差し替えを壊す。
- Electrobun は実機でしか動かないので、触れる所を 2 つに閉じ、残りを偽物でテストする。
- 保存のスキーマが 1 つなら、項目を足すときに読む側と書く側がずれない。
- 書き手は 1 プロセスなので、書き込みを並べて rename で置き換えれば、トランザクションが無くても途中の状態は残らない。
- 保存の前に発行すると、画面はまだ無い記録を取りに行く。
- JS は `await` のたびに割り込まれる。ロックの中と外の待ちを取り違えると、取り合いか、黙って止まる待ち合いになる。
- Electrobun の RPC は投げた例外の `message` しか運ばず、`Error` でない値では画面が時間切れまで待つ。
- 終わる途中で claude を起こすと、アプリが終わったあとに claude が残る。

## How to apply

- [ ] 新しい import が、層の向きと、`electrobun`・SDK・`zod`・`node:child_process` を読んでよいファイルの中にあるか
- [ ] 業務の判断を Service や Manager に書いていないか。保存してから発行しているか
- [ ] I/O のメソッドが `signal` を受けて最後まで渡し、取り消しを包まずに投げているか
- [ ] `Serial` の `run` の中で、同じ `run` か逆の順のロックを待っていないか。投げっぱなしの仕事が、呼び出し元が待つロックを取っていないか
- [ ] 受け手と Electrobun のコールバックが投げないか

## 関連

- [typescript](typescript.md) / [error-handling](error-handling.md) / [backend-external](backend-external.md) / [backend-domain](backend-domain.md) / [rpc-api](rpc-api.md) / [testing](testing.md) / [web-architecture](web-architecture.md)
- [docs/design.md](../../docs/design.md)
