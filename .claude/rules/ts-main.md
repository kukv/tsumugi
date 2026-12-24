---
paths: ["backend/src/main/**/*.ts"]
---

# TS Main

`backend/src/main` は Go の `main.go` と `internal/desktop`(画面向けのサービス、画面向けの型、エラーの変換、イベントの送り出し、通知と Dock)を TS に移したもの。層と依存の向きは [ts-infra](ts-infra.md) の「層」、名前・エラー・値オブジェクトの扱いは [ts-domain](ts-domain.md)、エラーと `code` の対応は [error-handling](error-handling.md) に従う。ここには main に固有の書き方だけを置く。

## Rule

### Electrobun に触れるのは 2 つのファイルだけ

- `electrobun`(と `electrobun/*`)を import するのは `main/electrobun.ts` と `main/index.ts` だけ(`backend/src/layers.test.ts` が確かめる)。
- `electrobun.ts` は Electrobun の機能を、`compose.ts` の `Host`(通知、Dock、窓が前にあるか、窓を前に出す、画面へ送る、フォルダ選び、URL を開く)と、`shutdown.ts` の `QuitEvents` に結ぶだけにする。判断を置かない。
- `index.ts` は `compose` を呼び、`BrowserView.defineRPC<TsumugiRPC>({ maxRequestTime, handlers })` を `BrowserWindow` に渡し、`attach`・`start`・`bindQuit` を呼ぶだけにする。契約(`rpc/schema.ts`)が Electrobun の RPC の形に合うことも、ここで型だけで確かめる。
- それ以外(`compose.ts`・`service.ts`・`rpc.ts`・`errors.ts`・`views.ts`・`spec.ts`・`publisher.ts`・`notifier.ts`・`shutdown.ts`・`log.ts`・`window.ts`)は interface か関数で受け、テストする。Electrobun の型が要るときは、使う分だけを形で書く(`notifier.ts` の `Notifications`、`electrobun.ts` の `Win`)。

### 利用者の環境は `System` で受ける

- ログ・ログインシェル・状態の置き場所・`ghq root`・claude(起動と版の確かめ)は `compose.ts` の `System` で受ける。本物は `realSystem()`。テストは一時ディレクトリと偽物で組み、利用者のログ・dotfiles・アプリのデータの置き場所に触れず、本物の claude を起動しない。
- 状態の置き場所は `infra/config` の `appSupportDir()`。`Utils.paths.userData` は使わない。

### 要求の受け手は投げない

- 受け手(`rpc.ts` の `handlers`)は、どの要求も `Result` で返す。サービスが投げたもの(同期でも、`Error` でない値でも)は `errorMarshaler` で `ApiErrorBody` にし、変換が投げても `internal` にする。Electrobun は投げた例外の `message` しか運ばず、`Error` でない値が投げられると画面は時間切れまで待つため。
- 要求の上限(`maxRequestTime`)は bun の側も webview の側も `Infinity`(`rpc/schema.ts`)。
- 終わり始めたら(`Shutdown.started`)、受け手はサービスを呼ばずに `conflict`(「アプリを終えています」)で断る。`stopAll` のあとに届いた `send` などで claude を起動し直さないため。
- Electrobun のコールバック(押された通知、窓のイベント)から呼ばれるものも投げない。ログに残して捨てる。

### 起動の順

`compose.ts` は Go の `main.go` の `run` と同じ順に組む。

1. ログ(`log.ts` の `startLog`。始められなければ警告にする)
2. `shellenv.importEnv`
3. `config.appSupportDir`(分からなければ起動しない)
4. `ghq root`(失敗したら空の値)と `filestore.open`(読めなかった状態の退避は警告にする)
5. 設定
6. 送り出し(`Publisher`。送り先は `start` で結ぶ)
7. 通知とバッジ
8. 見張り
9. Manager(`spec` は、オーケストレーションを呼ぶたびに引いて遅れて結ぶ)
10. ワークスペース
11. タスク
12. オーケストレーション
13. `importOnce`(失敗は警告)
14. 起動時の警告: `plugin.install`(待つ。コマンドの一覧の取り直しが `pluginDir` を使うため)と `checkVersion`(上限 10 秒。待たない)。失敗は警告にし、起動は止めない
15. コマンドの一覧の取り直し(投げっぱなし、上限 30 秒)
16. サービスと受け手

`checkVersion` を待たずに `compose` が戻るので、答えない claude があっても窓は遅れない。警告の欄の要求(`Service.warnings`)が、版の確かめが終わるのを待ってから写しを返す(確かめは reject しない)。終え方(`Shutdown`)は確かめを待たない。

窓は `compose` のあとで `index.ts` が作り、`attach` で窓と画面への送り先を結んでから `start`(送り出しの送り先、通知の受け手、見張り)を呼ぶ。

### 終わり方

- 片づけ(`shutdown.ts` の `Shutdown`)は `stopAll` → 見張りの `close` → 送り出しの `disconnect` の順に流す。エージェントを止めているあいだも状態を発行するので、見張りと送り先は `stopAll` のあとで外す。
- 片づけは一度だけ走らせ(2 度目の `run` は同じ Promise を返す)、全体に 10 秒の上限を付ける。片づけの 1 つが投げても残りを流し、`run` は reject しない。上限に当たったら、警告のあとに `killAll`(`Manager.killAll`)で残った claude を子孫ごと同期で止めてから終える。
- Electrobun の `before-quit` は同期で流れて待てない。`bindQuit` は、1 回目の `before-quit` を止めて(`response = { allow: false }`)片づけを走らせ、終わったら印を立てて `quit` で改めて終える。片づけの途中の `before-quit` も止める。印のあとの `before-quit` は止めない。

### ログ

- `log.ts` の `startLog` は `console` を標準エラーとログのファイル(`infra/logfile`)の両方へ流し、捕まえ損ねた例外と rejection をログに残す(Go の `debug.SetCrashOutput` の代わり)。受け手は `prependListener` で、Electrobun が読み込んだときに足す受け手より前に置く。捕まえ損ねた例外では Electrobun の受け手がアプリを終える(Go の panic と同じ)。rejection では終えない。Electrobun の受け手も `console` に書くので、その行もファイルに残る(rejection は 2 行になる)。
- ログの文と、2 つめの引数のオブジェクトのキーは Go と同じにする([ts-infra](ts-infra.md) の「ログ」)。

### テスト

- Go の `internal/desktop` のテストは、[ts-domain](ts-domain.md) の「テスト」と同じく `describe("TestXxx")` を Go のテスト関数と一対一にする。Go に無いテスト(受け手、組み立て、終わり方、ログ)は、`describe` の名前を `Test` で始めない。
- 型で満たすことの確かめ(Go の `main.go` の `var _`)は、実装の `implements` か、すでにあるテストの型の注記に置き、`compose.ts` には重ねない(`session.Manager` は `app/session/manager.test.ts`、`task.Service` は `app/task/service.test.ts`、`Notifier`・`DockBadge`・`Publisher` は `implements`)。

## Why

- Electrobun は実機でしか動かず、テストで読み込むと窓や ffi に触れる。触れる所を 2 つのファイルに閉じ込めれば、残りはすべて偽物でテストできる。
- Go の Wails は要求に上限が無く、エラーの形も保ったが、Electrobun はどちらも違う。受け手で `Result` に包み、上限を外して、Go と同じ振る舞いにする。
- 終わる途中の要求で claude を起動し直すと、アプリが終わったあとに claude が残る。

## How to apply

✅ `compose(host, realSystem())` / テストで `compose(fakeHost(), fakeSystem())` / `handlers(service, marshal, () => shutdown.started)` / `bindQuit(quitEvents, quit, shutdown)`
❌ `compose.ts` で `import { Utils } from "electrobun/main"` / 受け手で `throw` / `before-quit` の中で `await shutdown.run()` を待つつもりで書く / `Utils.paths.userData` に状態を置く

## 関連

- rule: [ts-infra](ts-infra.md) / [ts-app](ts-app.md) / [ts-domain](ts-domain.md) / [error-handling](error-handling.md) / [desktop-api](desktop-api.md)
