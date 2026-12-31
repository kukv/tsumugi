# PR 3「相手のタスクと会話が見える」実装計画

## 0. 結論

- **2-2b-3（覚える）と 2-3 を待たずに、3 本とも main から出せる。** 載る土台は「つながったあと（`Link` の `open`）」だけで、そこは main にある。
- 分け方は **3-0 上限 → 3-1 タスクの一覧 → 3-2 会話**。積み重ねず、前の PR が main に入ってから次を main から出す。
- 3-0 は `infra/remotelink/link.ts` とそのテスト、決まりの 1 行だけの小さい PR で、今すぐ出せる。
- 待つのは「つなぎ直したあとの動き」の確かめだけ（2 節）。

### 利用者向けの要約

つないだ相手の PC で、どのタスクが動いていて、どれが返事待ちかを、手元の tsumugi で見られるようにする。会話も読める。見るだけで、送信、許可、質問への返答はできない（PR 4）。

つなぐと、**相手からもこの PC のタスクと会話が読める**。設定がオフの人には何も変わらない。

```
 タスク
  ログイン画面の修正            ← 手元のタスク（今のまま）
  請求書の出力        返事待ち
 相手の PC: WIN-PC              ← ここから足す（つながっている間だけ）
  在庫の集計     仕事用  返事待ち
  README の更新  個人
```

3-1 ではタスクの行と返事待ちの印だけを出し、行は押せない。3-2 で行を選ぶとエージェントが下に出て、会話が開く。会話の見出しに PC 名の札、入力欄の場所に「WIN-PC の会話です。表示だけできます」の帯を出す。

### 決定済み（変えない）

案 A の並べ方／会話は新しいほうから 200 項目、合計 20 万字、1 文 2 万字まで／アーカイブしていない全タスクを見せる／通信の番号は 1 のまま／オフの人には何も変わらない／3-1 と 3-2 に分ける／更新後に確かめ直さない／作成と削除に `TaskChanged` を足す（3-1 に入れ、PR の本文にも書く）。

### 決まったこと（承認のとき）

1. 上限は、届く通数が 10 秒に 1,000 通、送る側でたまる量が 8 MiB。超えたら切る。
2. 許可のポップアップに 1 文足す。3-1 では「許可すると、互いのタスクの一覧が見えます」、3-2 で「許可すると、互いのタスクと会話が見えます」。
3. 3 本とも同じブランチで順に出す。前の PR がマージされたら main を取り込み、次の PR を出す。前の PR がマージされるまで、次の分は push しない。
4. 渡す JSON は、項目を 1 つずつ選んで詰める。丸ごと写してから消す作りにしない。
5. 相手の会話に書かれた外の画像を自動で読みに行かないことを、3-2 のテストで示す。
6. 会話に書かれた秘密が相手に見えること（3-2）と、ワークスペースの名前が見えること（3-1）を、PR の本文に書く。
7. 2-2b-3 の下ごしらえの PR が先に main に入ったら、3-1 の Task 2 の前に取り込む。

## 1. PR の分け方

| PR | 中身 | コードの前提 | 規模（推測） |
|---|---|---|---|
| 3-0 | 届く通数と、たまる量の上限 | 無し | 150 行 |
| 3-1 | 相手のタスクの一覧 | 無し。決定どおり 3-0 のあとに入れる | 1,000 行 |
| 3-2 | 相手の会話 | 3-1 | 1,200 行 |

3-0 のレビューが通ったら 3-1 の作業を手元で始められる（コードは同じファイルを触らない）。PR を出すのは 3-0 のマージ後。

## 2. 待つもの

| もの | 何を待つか | それまでの動き |
|---|---|---|
| 自動でつなぎ直ったあと、同じ会話をまた出す | 2-2b-3 | 切れたら「接続が切れました」を出す。手でつなぎ直すと、相手の ID は指紋だが、鍵を起動ごとに作るので、相手の再起動後は別の相手になる |
| 「更新後に確かめ直さない」の確かめ | 2-2b-3 | 今はつなぐたびに許可が要るので、当てはまる場面が無い |
| 「切断中」で残る相手を一覧に出さない | 2-2b-3 の `RemoteView.peers` の形 | 今の `peers` はつながっている相手だけ。`canListTasks` は接続中だけ true と決めるので、2-2b-3 のあとも画面の条件は変わらない |
| 実機 2 台での確かめ（macOS と Windows） | 2-3 の結果。別にも流せる | 同じ PC の中の 2 台ぶんのテストで確かめる |

## 3. 3-0 の上限

どちらも `infra/remotelink/link.ts` の `conn()` に置く。1 通の大きさの上限と同じ場所で、`app/remote` は変えない。

| 上限 | 値 | 超えたら | 理由 |
|---|---|---|---|
| 届く通数 | 10 秒の区切りごとに 1,000 通 | すぐ切る | 一番多い正しい使い方は、返事 1 件の 100 通（200 万字 ÷ 2 万字）と、毎秒 1 通までの `changed`、15 秒ごとの `ping`。約 9 倍の余裕がある |
| 送る側でたまる量 | `write` のあとの `writableLength` が 8 MiB を超えたら | すぐ切る | 返事 1 件の最大は 60,065 バイト × 100 通 = 約 6.0 MB。まるごとたまっても切れない |

- 大きさの上限を超えたときと同じく、ログは出さない（つながる前の相手は誰でも来られるので、ログを増やさせない）。
- つながる前にも同じ通数の上限を掛ける。今は、照合前に知らない種類の通信を時間切れまで送り続けられる。
- 切れたときの後始末は今の `closed` の道をそのまま使う。画面には、普通の切断と同じに見える。
- 時刻は `performance.now()` で見る。スリープで時計がずれても誤って切らない。
- 前の版は `ping` だけを送るので、上限には掛からない。

**確かめていないこと**: Bun の `writableLength` は、メモリの中の TLS では `write` の直後に増えた（1.5.0 で計測）。一方、300 ms 後には、相手が読んでいなくても 0 に戻った（メモリの中の管がためたため）。本物の TCP では、サンドボックスが待ち受けを断る（EPERM）ので計れていない。3-0 のテストは本物の TCP で「読まない相手に送り続けると切れる」を確かめ、手元では skip、CI の macOS と Windows で流す。CI で増えないと分かったら、実装を変える前に報告する。

## 4. 通信の約束（番号 1 のまま足す）

```
hello に足す      "operations":["tasks"]           3-2 で "timeline" を足す
頼む              {"type":"request","id":1,"operation":"tasks"}
                  {"type":"request","id":2,"operation":"timeline","agent":"<ID>"}
返す              {"type":"response","id":1,"body":"<JSON の一部>","last":false}
断る              {"type":"refused","id":1,"reason":"unsupported|not_found|busy|failed"}
変わった          {"type":"changed","operation":"tasks"}
                  {"type":"changed","operation":"timeline","agent":"<ID>"}
```

- `body` は UTF-16 で 20,000 字ずつ。日本語、絵文字、制御文字など 7 種で計り、最大 60,065 バイトで 64 KiB に収まった。
- 頼む側: 1 台につき 1 件ずつ順に頼む。**30 秒のあいだ何も届かなければ**諦める（1 通届くたびに延ばすので、遅い回線で大きい返事を捨てない）。つないだ本文が 200 万字を超えたら失敗にする。遅れた返事は `id` で捨てる。
- 答える側: 1 件ずつ答え、途中に来た頼みは `busy`。本文が 200 万字を超えるなら、会話は古い項目を減らし、一覧は `failed`。
- `changed` は中身を載せず、1 秒ぶんを 1 通にまとめる。送るのは、一度 `tasks` を取った相手と、最後に `timeline` を取った 1 体の分だけ。
- `operations` が無い、配列でない、知らない値を含むときは、知っている値だけを残す（切らない）。`reason` が知らない値なら `failed`。
- 扱うのは `open` のときだけ。許可を待つ間に届いた `request` には答えない。
- `hello` は、一番長い名前（日本語 255 文字）で今 807 バイト、`tasks` を足して 830 バイト、もう 2 つ足しても 848 バイト（計測済み）。1 KiB に収まる。同じことをテストにする。

### 前の版の相手とつないだとき

前の版は、今の main と、2-1〜2-2b-2 を含む版。

| 組み合わせ | 動き |
|---|---|
| 新 → 前（こちらが見る） | 前の版は `operations` を送らない。0 件とみなし、1 通も頼まず「相手の tsumugi では使えません」を出す |
| 前 → 新（相手が見る） | 前の版は頼まないので、こちらのタスクは渡らない。画面も今のまま |
| 新の `hello` を前が読む | 知らない項目を落とすので、つながる |
| 3-1 と 3-2 | 一覧は見える。会話だけ「相手の tsumugi では使えません」 |
| 2-2b-3 の前と後 | `revoked` は知らない種類として無視し合う。タスクと会話のやり取りには関わらない |
| 番号が合わない | 今の「更新してください」のまま |

## 5. 渡すもの、渡さないもの

| | 渡す | 渡さない |
|---|---|---|
| 一覧 | ワークスペースの表示名、タスクの ID と表示名、エージェントの ID・役割・名前・表示名・状態・クローズ済みか | パス、リポ、ブランチ、モデル、使用率、設定、方針、成果、アーカイブ済み、動かしているサブエージェントとプロセス |
| 発言 | 時刻、話し手、本文、送り手、宛先、送れなかった理由、添付の名前 | 発言の ID、書き直せるか、添付の ID・大きさ・中身 |
| 作業 | 道具の名前と表示名、入力の要約 200 字、結果の 1 行目 200 字、成否、相手と本文 | 入出力の全体 |
| 許可確認と質問 | 道具名、入力の要約 2,000 字、状態、質問・選択肢・答え | 許可確認の ID、入力の全体 |
| そのほか | エラー、圧縮とクリアの目印 | |

**弱い点**: 本文やコマンドに書かれたパスや秘密は、そのまま相手に見える。`RemoteDialog` の説明に「会話に書かれた内容はそのまま見えます」と書く（3-2）。

相手のものは「指紋と ID」の組で指し、手元の `tree` に混ぜない。届いた一覧と会話はメモリにだけ持ち、保存もログもしない。

## 6. ぶつかる所（2-2b-3）と切り方

先に main に入ったほうに、あとの PR が rebase で合わせる。あとから直すだけの PR は作らない。

| ファイル | 2-2b-3 の変更 | PR 3 の変更 | 小さくする切り方 |
|---|---|---|---|
| `infra/remotelink/link.ts` | 無いか、少し | 3-0 の `start` と `send` だけ | 3-0 を先に入れる |
| `app/remote/link.ts` | コードなしの `hello`、`revoked` | `open` の 1 通を渡す口、`tell`、`hello` の `operations` | 手順は新しい `exchange.ts` に置き、`link.ts` は受け渡しだけ |
| `app/remote/service.ts` | 覚える、つなぎ直し、取り消し、保存 | `Peer` に `exchange` を 1 つ、`onEnd` で閉じる 1 行、`tasks` と `publish` | 既にある関数の中は 1〜2 行ずつ |
| `domain/remote/protocol.ts` | `revoked` | 4 種類と `operations` | 追記だけ |
| `rpc/views.ts` の `RemoteView.peers` | 状態と理由 | `canListTasks`、`canReadTimeline` | 項目を足すだけ。今ある項目の意味は変えない |
| `main/compose.ts` | 保存先と錠を渡す | `catalog` を渡す、発行先を足す | 別の行 |
| `RemoteDialog.tsx` | 取り消し、状態、説明 | 説明の 1 文 | **同じ文を触る。** あとの PR が両方の内容で書き直す |
| `Sidebar.tsx` | 下の「リモート接続」の行の右 | タスク一覧の中に `<RemoteTasks />` を 1 か所 | 離れた行 |
| `fake.ts`、`remotelink.test.ts`、`design.md`、設計書 | 追記 | 追記 | 会話とタスクのテストは別ファイルに置く |

接続中かどうか（`Status.peers[].connected`）は、2-2b-3 の 2 つ目の PR（覚える）で入る。それまで `peers` はつながっている相手だけ。

## 7. Task

進め方は `superpowers:subagent-driven-development`。実装と直しは Sonnet、Task ごとのレビューは別の Opus。PR ごとに全体レビューと、別の担当による安全面だけのレビュー（どちらも Opus）。テストを先に書く。マージはしない。

### 3-0

**Task 1: 上限** — `backend/src/infra/remotelink/link.ts`、`link.test.ts`、`.claude/rules/backend-external.md`（「別の PC との通信」に 1 行）
- テスト: 10 秒に 1,000 通は届き、1,001 通目で切れる／区切りをまたげば続けて届く／1,000 通目までの行は渡り、切れたあとの行は渡らない／読まない相手に送り続けると切れ、送る側が例外を投げない／6 MB の返事 1 件は、読む相手なら切れずに全部届く。
- 時刻を進めるテストのために、`conn` に時計を渡せるようにする（既定は `performance.now`）。

### 3-1

**Task 1: 通信とタスクの形（domain）** — `domain/remote/protocol.ts`、新しい `parts.ts`、`tasks.ts`、入口 `remote.ts`
- `Message` に `request`、`response`、`refused`、`changed`。`hello` に `operations: readonly Operation[]`。
- `parts.ts`: `partLength = 20_000`、`split(text)`、`Parts`（つなぐ。200 万字を超えたら `ConflictError`）。
- `tasks.ts`: `SharedAgent { id, role, name, title, status | "unknown", closed }`、`SharedTask { id, title, agents }`、`SharedWorkspace { title, tasks }`、`shareTasks`、`formatTasks`、`parseTasks`。届いた名前からは見えない文字を除き、200 文字で切る。知らない状態は `"unknown"`。
- `remote.Request`（許可を待つ要求）は使用済みなので、同じ名前の型は作らない。
- テスト: 5 節の渡さない項目が JSON に出ない／知らない項目・種類・状態で壊れない／形が違うときの文と `cause` に中身が入らない／`hello` が 1 KiB に収まる／分けてつなぐと元に戻る（片割れのサロゲートも）。

**Task 2: 手順（app）** — 新しい `app/remote/exchange.ts` と `catalog.ts`、`link.ts`、`service.ts`、`app/events.ts`、`app/task/service.ts`、`close.ts`
- `Exchange`（1 本の接続の、頼む側と答える側）: `receive(m)`、`tasks()`、`markTasks()`、`close()`。
- `Catalog { workspaces(), tasks(), status(id) }`。`Service.tasks(fingerprint)`、`Service.publish(e)`。
- `Link` に `tell(m)` と `LinkDeps.onMessage(m)`、`onHello(name, operations)`。
- イベント `RemoteTasksChanged { peer }`。`Event` を網羅する `attention/watcher.ts` と `main/publisher.ts` にも足す。
- タスクの作成と削除で `TaskChanged` を発行する。手元のほかの画面もこれで取り直すが、見た目は変わらない。
- テスト: 答え、`busy`、`unsupported`、`failed`／30 秒の無応答と、届くたびに延びること／遅れた返事を捨てる／切断とオフで、待っている頼みがすぐ終わる／1 秒ぶんの `changed` が 1 通になる／一度も取っていない相手には `changed` を送らない／許可の前の `request` に答えない／前の版の相手に 1 通も頼まない／作成と削除で `TaskChanged` が 1 回ずつ出る。

**Task 3: 契約と配線** — `rpc/schema.ts`、`rpc/views.ts`、`main/{compose,service,views,publisher}.ts`、`rpc.test.ts`、`frontend/src/api/`、新しい `main/remotetasks.test.ts`
- `remoteTasks({ peerId }) → RemoteWorkspaceView[]`、message `remoteTasksChanged { peerId }`、`RemoteView.peers[].canListTasks`。
- `sessions` と `taskService` の発行先に `remoteService` を足す。`sessions` は先に作るので、`{ publish: (e) => remoteService.publish(e) }` で遅れて引く。`remoteService` 自身の発行先には足さない（回り続けないように）。
- テスト: 2 台を組み、偽の `Transport` と本物の `Tls` の両方で、一覧が見え、状態の変化が届き、切ると読めなくなる。ログとファイルに、届いたタスク名が出ない。オフでは何も送らない。

**Task 4: 画面** — 新しい `features/remote/RemoteTasks.tsx`（Story とテスト）、`useRemoteTasks.ts`、`Sidebar.tsx`、`useAgentEvents.ts`、`queryKeys.ts`、`RemoteDialog.tsx`、`RemoteRequest.tsx`
- 状態ごとの表示: 読み込み中、0 件「まだありません」、失敗、前の版「相手の tsumugi では使えません」、返事待ち（読み上げは「相手の PC で返事待ち」）、「状態不明」。
- 行はボタンにしない。いなくなった相手のクエリは `removeQueries` で捨てる。
- 失敗の文: 「相手の PC とつながっていません」「相手の PC から返事がありません」「相手の PC で読み込めませんでした」。
- 説明文の「できるのは、つながったことの確認だけです」を「つなぐと、互いのタスクの一覧が見えます」に直す。

**Task 5: 文書と PR** — `docs/design.md`（6.7 節、サイドバー、ダイアログ）、設計書、`.claude/rules/backend-external.md`

### 3-2

**Task 1: 会話の形（domain）** — 新しい `domain/remote/timeline.ts`
- `SharedItem`（7 種類と `unsupported`）、`SharedTimeline { omitted, items }`。200 項目、合計 20 万字、1 文 2 万字。文字はコードポイントで数え、切った末尾に「…（以下略）」。最低 1 項目は残す。作業は道具 100 件か 50,000 字ごとに分ける。
- テスト: 上限の境目、長すぎる 1 項目、渡さない項目が出ない、知らない種類は `unsupported`、道具だけの長い会話でも JSON が 200 万字に収まる。

**Task 2: 手順と契約** — `exchange.ts`、`catalog.ts`、`service.ts`、`rpc/*`、`main/*`
- `Service.timeline(fingerprint, agentId)`、`RemoteTimelineChanged { peer, agent }`、`remoteTimeline({ peerId, agentId }) → { omitted, items }`、`remoteTimelineChanged`、`canReadTimeline`、`ItemKind` に `"unsupported"`。
- アーカイブ済みのタスクのエージェントは `not_found`（ID を知っていても読めない）。

**Task 3: 画面** — `RemoteTasks.tsx`（行をボタンにし、エージェントを出す）、新しい `RemoteConversation.tsx`、`TimelineItem` と `PermissionCard` と `QuestionCard` に `readOnly`、`useViewing`
- 操作のボタンは、押せない形で並べず、出さない。相手の会話を開いている間は、手元の右の欄を出さない。選んだ相手の会話は保存しない。
- 文: 「これより前の N 項目は相手の PC で確かめてください」「まだやり取りはありません」「この版では表示できません」「相手の PC にこのタスクはありません」。切れたら「<PC 名> との接続が切れました」と「手元のタスクに戻る」。

**Task 4: 文書と PR**

## 8. Review Focus

1. 許可の前、オフのあと、切断のあとに、タスクや会話が 1 通も出ないこと。
2. 渡さない項目（とくにパス、許可確認の ID、アーカイブ済み）が、JSON、画面、ログ、エラーの文のどこにも出ないこと。
3. 相手の会話の画面から、手元のエージェントに送信や許可ができないこと（手元と相手で ID が同じでも）。
4. 相手の本文が手元の表示の部品（Markdown、図、リンク）を通るとき、手元の会話より多くのことができないこと。外の画像を自動で読みに行かないかも見る。
5. 遅い相手、止まった相手、頼み続ける相手で、メモリとタイマーが残らないこと。

## 9. 範囲に入れないこと、残ること

- PR 4: 送信、許可と質問への返答。入れないもの: タスクの作成と片付け、添付の中身、差分と PR、OS の通知。空の枠も作らない。
- ワークスペースの名前の変更、作成、閉じるは、今もイベントを出さない。相手の画面には、次にタスクか状態が変わったときに反映される。直すなら別の変更になるので、ここでは足さない。

## 10. 確かめたこと、確かめていないこと

- 計った: 20,000 字ごとの分割の大きさ、`hello` の大きさ、メモリの中の TLS での `writableLength`。
- 確かめていない: 本物の TCP での `writableLength`、実機 2 台での動き、行数の見積もり。
- 2-2b-3 の変更は、main にある計画 2 本から読んだ見込みで、新しい計画はまだ見ていない。
