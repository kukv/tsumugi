# 別の PC の tsumugi とつなぐ 2-3: アドレスだけを直せる。鍵を作り直せる 実装計画

**目的:** 相手の PC のアドレスが変わっても、コードも許可もなしで直せる。この PC の鍵を画面から作り直せ、記録が壊れたときも画面から直せる。
**元の設計:** `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`
**進め方:** superpowers:subagent-driven-development。Task ごとに実装(Sonnet)とレビュー(別の Opus)を分け、最後に全体と安全面のレビュー。レビュー後の直しも、別の担当のレビューに掛ける。

## 1. 利用者が決めたこと(2027-01-02。どれもおすすめどおり)

- **直したアドレスは、押したらすぐ保存し、すぐつなぎに行く。** 相手の PC が止まっていても直せる。打ち間違えても「切断中」のままで、もう一度直せる。別の PC が応答したら、何も送らずに切り、行に理由を出す。
- **鍵を作り直すとき、つながっている相手の記録も消す。** 「取り消す」と同じ知らせを送ってから切る。届いたかは確かめられない。
- **鍵か相手の記録が壊れて使えないときも、画面から直せる。** 一時的に読めないだけのこともあるので、先にリモート接続をオフ→オンして試すよう、確かめの文に書く。置き場所がリンクになっているか権限が無いときは、押すと失敗したことだけが出る(原因はログに残る)。別の tsumugi が使っているときと、置き場所が分からないときは、ボタンを出さない。

**「再作成」の中身:** 「鍵を再作成」を押した時点では、鍵と相手の記録を消すだけ。新しい鍵は、次に接続コードを作るか入れるときにできる。PR の本文と設計書にも、このとおり書く。

## 2. 作り直したあと、相手の PC でどう見えるか

| 作り直したときの相手 | 相手の PC の記録 | 見え方 |
|---|---|---|
| 接続中 | 消える(知らせが届けば) | 一覧から行が消える |
| 切断中で、相手がコードを入れた側 | 残る | 「切断中」のまま。この PC が待ち受けている間は「別の PC が応答しました」も出る |
| 切断中で、相手がコードを出した側 | 残る | 「切断中」のまま。理由は出ない |

- 残った相手と新しいコードでつなぐと、相手の一覧に同じ名前の行が 2 つ並ぶ。古いほうは相手の PC で取り消す。名前が同じだけでは同じ PC と言えないので、自動では消さない。
- 切断中だった相手の PC は、古い鍵を信じ続ける。鍵が漏れた疑いがあるときは、相手の PC でも取り消す必要がある。確かめの画面に必ず書く。

## 3. PR の分け方

| | できるようになること | Task | 見込み(テスト込み) |
|---|---|---|---|
| 2-3a | 相手のアドレスが変わっても、コードも許可もなしで直せる | 1、2 | 600〜800 行 |
| 2-3b | 鍵を作り直せる。記録が壊れたときも画面から直せる | 3、4、5 | 1,100〜1,500 行 |

- 2-3b は、2-3a が main に入るまで push しない。
- 会話の表示(3-2a)と `app/remote/service.ts`、`rpc/`、`main/` で重なる。どちらの PR も push の前に `origin/main` を確かめ、先に入っていれば取り込み、テストを流し直してから push する。

## Global Constraints

- 対象は macOS と Windows。ポート 28460、通信の番号 1、通信の形、`identity.json` と `peers.json` の形、設定は変えない。
- オフなら、待ち受け、接続、鍵の用意、`remote/` の作成をしない。
- 鍵、証明書、合言葉、コード、届いた中身、相手の名前とアドレス、手元のパスを、ログとエラーに出さない。ログの 2 番目の引数は `{ err: errorText(e) }` だけにする。
- 相手の PC にアドレスを渡さない。
- config、guard、sandbox、`main/spec.ts`、`exchange.ts`、`catalog.ts`、依存、CI、リリースは触らない。
- 切断中の相手に取り消しを伝える仕組み、接続中と切断中の見せ方、ワークスペースごとの表示は足さない。途中で見つけた別の問題は、直さずに報告する。
- 決まりは `.claude/rules/*.md`。とくに、app は infra を読まない、`null` は JSON と React の境界だけ、文言は短い です・ます、ラベルは体言止め。
- 画面の部品は新しいファイルに分け、`service.ts` は足す分を 1 か所にまとめる。

## Review Focus

- アドレスの保存を待つ間に取り消す: 相手の記録が戻らず、つながらない(Task 1)。
- 前のアドレスへつなぎかけの最中に直す: 前のつなぎかけが新しいほうを止めず、タイマーも残らない(Task 1)。
- アドレスの欄に URL かポートつきを入れる: 理由が出て、入れた値が残る(Task 2)。
- 壊れた記録を消す途中で失敗する: 理由が出て、もう一度押せる(Task 3、4)。
- 鍵の再作成とオフ、終了が重なる: 何も残らず、次にオンにすると使える(Task 4)。

## PR 2-3a

### Task 1: アドレスを直して、すぐつなぎ直す

**Files:**
- Modify: `backend/src/domain/remote/peer.ts`、`backend/src/app/remote/service.ts`
- Test: `backend/src/domain/remote/peer.test.ts`、`backend/src/app/remote/service.test.ts`
- `Status` に項目が増えるので、型検査かテストが落ちる所(`main/` のテストの期待値など)も合わせる。`RemoteView` は Task 2 で変える。

**Interfaces:**
- Produces:
  - `changeAddress(old: KnownPeer, address: Address): KnownPeer`(`peer.ts`)。アドレスだけを替え、`issued` と名前は変えない。
  - `Service.changeAddress(fingerprint: remote.Fingerprint, address: remote.Address): Promise<void>`
  - `Status.peers[].address: remote.Address | undefined`。`this.known(fingerprint)?.address`(断るか取り消して消せずに残った相手は undefined)。

**振る舞い:**
- `ready()` を通す(オフ、読み込み中、使えないとき)。覚えていないか、アドレスの役が無い相手は `ConflictError("この相手のアドレスは変更できません")`。
- 保存は `Keeper.save` を使い、判定は merge の中でもう一度する。保存の順が来たときに、記録に無い、アドレスの役が無い、取り消し中(`distrusted`)なら、同じ文で投げて何も書かない。`Repository` も `ConflictError` を投げうるので、自分の断りと保存の失敗を、種類だけで見分けない。
- 保存できなければ、前のアドレスのまま `ConflictError("アドレスを保存できませんでした。もう一度試してください")`。原因はログに出す(このメソッドのコメントに、包む理由を書く)。
- 保存のあと、オフになっていれば `off()`、保存を待つ間に断るか取り消していればその理由(`cutSince`)で投げる。
- そのあと、行の理由(`problems`)を消し、つなぎ直し(`rejoins`)を捨てて、`maintain()` と `changed()` を呼ぶ。**`rejoins` から外してから、つなぎかけを止める。** 逆にすると、止めたときの `onEnd` から呼ばれる `maintain()` が、捨てる側にタイマーを付けて残す。
- つながっている接続は切らない。手でコードを入れている途中なら、終わってから新しいアドレスへ行く(今の `manual` の決まり)。
- `moved` の文を変える: 「覚えているアドレスで、別の PC が応答しました。相手のアドレスが変わったときは「アドレスを変更」で直してください」

- [ ] **Step 1: 失敗するテストを書く**
  - `peer.test.ts`: 「アドレスだけを直しても、待ち受ける役と名前は変わらない」(issued が true と false の両方)
  - `service.test.ts` に `describe("アドレスの変更")`:
    - 届かないアドレスを正しく直すと、時計を進めなくても、コードも許可もなしでつながる
    - 相手が止まっていても保存でき、相手が起きたらつながる。この PC を開き直しても新しいアドレスのまま
    - 直した先で別の PC が応答したら、1 行も送らずに `moved` を出す。もう一度正しく直すと、文が消えてつながる
    - 前のアドレスへの dial の途中/hello の返事待ち/60 秒の待ちの途中で直すと、どれもすぐ新しいほうへ行く。そのあとオフにすると `clock.pending` が 0
    - つながっている間に直しても切れず、次に切れたあと新しいアドレスへ行く
    - 両方の役を持つ相手を直しても、待ち受けが残る
    - 手でコードを入れている途中に直すと、その間は自動でつなぎに行かず、終わると新しいアドレスへ行く
    - 保存を待つ間の取り消し: 記録が残らず、つながらず、投げる。保存を待つ間のオフ: `off` で投げ、何も残らない
    - 保存の失敗: 決めた文で投げ、前のアドレスのまま、つなぎ直しは続く。もう一度で通る
    - コードを出しただけの相手、覚えていない相手、消せずに残った相手、オフ、使えないときは断り、保存しない
- [ ] **Step 2:** `cd backend && bun test src/app/remote src/domain/remote` が、足したテストで落ちるのを見る
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** 同じコマンドが通る。`bun test src/main` と `bunx oxfmt --check` も通る
- [ ] **Step 5:** Commit `feat: 覚えた相手のアドレスだけを直せるようにする(まだ画面から呼ばない)`

### Task 2: アドレスの変更の画面と配線

**Files:**
- Create: `frontend/src/features/remote/AddressDialog.tsx`
- Modify: `backend/src/rpc/{schema,views}.ts`、`backend/src/main/{rpc,service,views}.ts`、`frontend/src/api/{client,electrobun}.ts`、`frontend/src/features/remote/{RemoteDialog,useRemote}.ts(x)`、`frontend/src/testing/{fakeApi,samples}.ts`、`docs/design.md`(6.7 節のリモート接続のダイアログ)、`docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`
- Test: `backend/src/main/{rpc,remotelink}.test.ts` と `main/views` のテスト、`frontend/src/api/electrobun.test.ts`、`RemoteDialog.test.tsx`、`RemoteDialog.stories.tsx`

**Interfaces:**
- Consumes: Task 1 の `Service.changeAddress` と `Status.peers[].address`
- Produces: RPC `changeRemoteAddress: Request<{ id: string; address: string }, void>`、`Api.changeRemoteAddress(id: string, address: string): Promise<void>`、`RemoteView.peers[].address: string | null`(この PC がコードを入れた相手だけ。ほかは null)

**画面:**
- 相手の行: `address` があれば「アドレス 192.168.1.10」の行と、「取り消す」の隣に「アドレスを変更」。null なら、どちらも出さない。ボタンは「取り消す」と同じく `aria-describedby` で名前と結び、押したときに自分でフォーカスを当てる。
- `AddressDialog`: 題「アドレスの変更」、相手の名前(途中で折り返す)、欄「アドレス」(今の値が入っている)、「キャンセル」と「変更」(主な操作)。接続中なら「今の接続はそのままで、次につなぐときから使います」。
- Enter でも送る。日本語の変換中は送らない。空なら押せない。送っている間は二重に送らない(閉じて開き直しても)。失敗は中に出し、入れた値を残し、欄を変えたら消す。成功したら閉じる。相手が一覧から消えるか、アドレスの役が無くなったら閉じ、戻っても開かない。
- 読み直しで `address` が変わっても、入力中の値は変えない。

**文書:** 設計書の「つなぎ方」と「安全について知っておくこと」に、どちらの PC で直すかと、直した先の機器にこの PC の証明書が渡ること(名前と鍵は渡らない)を書く。`design.md` は行に出すものとダイアログの動きを書く。

- [ ] **Step 1: 失敗するテストを書く**
  - 両側の RPC の表に 1 行ずつ。`views` の変換で、アドレスの無い相手が null
  - `remotelink.test.ts`: 偽の Transport と本物の Tls の両方で、届かないアドレスに直す → 切る → 正しく直す → コードも許可もなしで接続中。URL を入れると `code: "validation"`。ログにアドレスが出ない
  - `RemoteDialog.test.tsx`: 上の「画面」の項目ごと
  - Storybook: 変更のダイアログの接続中、切断中、失敗
- [ ] **Step 2:** 足したテストが落ちるのを見る
- [ ] **Step 3:** 実装し、文書を直す
- [ ] **Step 4:** `cd backend && bun test src/main src/app/remote`、`bunx oxfmt --check`、`cd frontend && bun run test`、`bunx tsc`、`bun run lint`、`bun run format:check` が通る
- [ ] **Step 5:** Commit `feat: 相手の PC のアドレスを画面から直せるようにする`

## PR 2-3b

### Task 3: 鍵の置き場所を空にする部品

**Files:**
- Modify: `backend/src/app/remote/{repository,keeper}.ts`、`backend/src/infra/filestore/remotepeers.ts`、`backend/src/app/remote/remotetest/fake.ts`
- Test: `backend/src/app/remote/keeper.test.ts`、`backend/src/infra/filestore/remotepeers.test.ts`

**Interfaces:**
- Produces:
  - `Repository.clear(): Promise<void>`。中身を読まずに、`peers.json.tmp`、`identity.json.tmp`、`peers.json`、`identity.json` の順で消す。無いものは飛ばす。`lock.db` とフォルダは残す(消すと錠が効かなくなる)。先に `secureRemoteDir` を通し、リンクなら何も消さずに投げる。
  - `Keeper.reset(): Promise<"cleared" | "busy">`。呼んだその場で鍵と相手を手放し、先に呼んだ保存のあとで消す。

**振る舞い:**
- 相手を鍵より先に消すのは、途中で落ちても「古い鍵で相手は 0 台」の読める形で止めるため。書きかけを先に消すのは、途中で失敗しても鍵が残り、もう一度押せるようにするため。
- 錠を持っていなければ(壊れて読めず、外したあと)取り直す。別の tsumugi が持っていれば `"busy"` を返し、何も消さない。
- 消せたら、錠を持ったまま、空の置き場所を開いている状態になる。
- 消せなければ、錠を外し、開いていない状態にして投げる(次の `open` が、実際に残っているものを読み直す)。
- `close` と重なっても、最後は錠が外れ、中身を持たない。

- [ ] **Step 1: 失敗するテストを書く**
  - `remotepeers.test.ts`: 正常/鍵だけ/相手だけ/壊れた JSON/知らない番号/鍵と証明書の組違い、のそれぞれから消え、次に `load` が空を返し、新しい鍵を保存できる。`.tmp` も消え、`lock.db` は残る。何も無ければ何もせず、フォルダを作らない。フォルダかファイルのどれかがリンクなら投げ、全部が残る。`peers.json` を消せなければ `identity.json` が残る。エラーの文にパスと中身が出ない
  - `keeper.test.ts`: 呼んだその場で空になる/走っている保存のあとに消え、記録が戻らない/読めずに錠を外したあとでも取り直して消す/`"busy"` では消さない/失敗したら錠が外れ、次の `open` が残っているものを読む/途中の `close`/消したあとの `ensureIdentity` は違う鍵を作る
- [ ] **Step 2:** `cd backend && bun test src/app/remote/keeper.test.ts src/infra/filestore` が落ちるのを見る
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** 同じコマンドと `bunx oxfmt --check` が通る
- [ ] **Step 5:** Commit `feat: 鍵と相手の記録を消す部品を足す(まだどこからも呼ばない)`

### Task 4: 鍵の再作成

**Files:**
- Modify: `backend/src/app/remote/service.ts`
- Test: `backend/src/app/remote/service.test.ts`

**Interfaces:**
- Consumes: Task 3 の `Keeper.reset`
- Produces: `Service.renewKey(): Promise<void>`、`Status.canRenewKey: boolean`(オンで、鍵を持っているか、理由が `unreadable` のとき true。オフ、別の tsumugi が使っている、置き場所が分からない、鍵がまだ無い、のときは false)

**振る舞い:**
- 読み込みを待ってから、`canRenewKey` でなければ断る(オフなら `off()`、理由があればその文、鍵が無ければ `ConflictError("この PC の鍵はまだありません")`)。
- 接続を全部 `link.revoke` で終える(つながった相手には知らせが届き、ほかは閉じる)。世代を進め、コード、要求、待ち受け、タイマー、つなぎ直し、dial を捨てる。`stop()` と同じ処理を共有し、写さない。
- 途中だった手の接続とコードの作成は「鍵を再作成したので、中断しました」で終わる。世代が変わった理由を持ち、`off()` を決め打ちにしている所をそれに替える。オフ→オンで変わったときは、今までどおり `off()`。
- 消去と読み直しを `loading` に入れ、そのあとの `issueCode`、`connect`、`changeAddress` を待たせる。終わるまで `canRenewKey` は false。2 回目の呼び出しは、同じ結果を待つ。
- 消している間にオフになっていたら、読み直さない(オフなのに錠を取ってしまう)。`keeper.close()` は `stop()` だけが呼び、共有する処理に入れない(消す前に錠が外れ、別の tsumugi が取れてしまう)。
- 消せなければ、置き場所を読み直し、残っている状態に戻してから `ConflictError("鍵を再作成できませんでした。もう一度試してください")`。`"busy"` なら `usedByOther` の状態にして、その文で投げる。
- `moved` の文の後ろに足す: 「。相手が鍵を再作成したときは、取り消してから新しい接続コードでつないでください」

- [ ] **Step 1: 失敗するテストを書く**(`describe("鍵の再作成")`)
  - 次に作るコードの指紋が変わり、押しただけでは鍵ができない
  - 前の相手は、コードを出した側でも入れた側でも、自動ではつながらない
  - 接続中の相手の記録が消え、切断中の相手には残る。相手がコードを入れた側なら `moved` が出る
  - 新しいコードと許可でつなぎ直せ、相手の一覧に古い行と新しい行が並ぶ
  - 読めない記録から使えるようになる
  - 許可待ち、許可の保存中、手の接続(dial 中、許可待ち)、待ち受け開始の途中、タスクの一覧の頼みの途中で押すと、どれも決めた文で終わり、何も残らない
  - 途中のオフ、オフ→オン、終了。消すのに失敗するのとオフが重なっても、錠が外れて何も残らない。2 回押し。途中の `issueCode` は終わるまで待ち、新しい鍵で出る
  - 消せないとき: 文を投げ、残った相手が一覧に戻ってつなぎに行き、もう一度で通る。`"busy"` のとき
  - オフ、鍵が無い、別の tsumugi、置き場所が分からないときは断り、何も消さない
- [ ] **Step 2:** `cd backend && bun test src/app/remote` が落ちるのを見る
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** 同じコマンドと `bun test src/main`、`bunx oxfmt --check` が通る
- [ ] **Step 5:** Commit `feat: この PC の鍵を作り直せるようにする(まだ画面から呼ばない)`

### Task 5: 鍵の再作成の画面と配線

**Files:**
- Create: `frontend/src/features/remote/RenewKeyDialog.tsx`
- Modify / Test: Task 2 と同じ組。`docs/design.md` は 5 節(記録が壊れたとき)と 6.7 節、設計書は「鍵」「安全について知っておくこと」「出し方」

**Interfaces:**
- Consumes: Task 4 の `Service.renewKey` と `Status.canRenewKey`
- Produces: RPC `renewRemoteKey: Request<undefined, void>`、`Api.renewRemoteKey(): Promise<void>`、`RemoteView.canRenewKey: boolean`

**画面:** ダイアログの一番下に、`canRenewKey` のときだけ、見出し「この PC の鍵」とボタン「鍵を再作成」。使えない理由が出ているときも、true なら出す。確かめ「鍵の再作成」(「キャンセル」と、危ない操作の「再作成」):
- 「鍵を再作成しますか? 次の PC をすべて忘れ、すぐに切断します。もう一度つなぐには、新しい接続コードと許可が要ります」
- 覚えている相手全部の名前と「接続中」か「切断中」。多ければ中でスクロールする。0 台なら一覧を出さず、「次の PC をすべて忘れ、」を省く
- 「切断中の PC には古い記録が残ります。相手の PC でも取り消してください。鍵が漏れた疑いがあるときは、すべての相手の PC で、この PC が一覧に残っていないか確かめてください」(0 台なら、相手の PC でも取り消すよう伝えるところまでは出さず、「鍵が漏れた疑い」の文だけ出す)
- 壊れているとき: 一覧の代わりに「覚えている PC をすべて忘れます。読めないので、一覧は出せません。先に、設定でリモート接続をオフにしてからオンに戻し、直らないか試してください」。上の「鍵が漏れた疑い」の文も出す

**文書:** 押した時点では鍵と相手の記録を消すだけで、新しい鍵は次に接続コードを作るか入れるときにできること。2 節の表。「tsumugi をすべて終えてから手で消す」手順は、画面から直せない場合(リンク、権限)だけに残す。新しい版の記録を古い版で開いたときも「読めない」になり、作り直すと消えること。

- [ ] **Step 1: 失敗するテストを書く**: 両側の RPC の表/偽の Transport と本物の Tls で、作り直す → 相手の一覧から消える → 新しいコードでつながる/壊れた `peers.json` から直る/確かめに全部の相手が出る/やめると呼ばない/失敗と押し直し/二重に送らない/壊れたときの文/ボタンを出さない条件/Storybook
- [ ] **Step 2:** 足したテストが落ちるのを見る
- [ ] **Step 3:** 実装し、文書を直す
- [ ] **Step 4:** Task 2 の Step 4 と同じコマンドが通る
- [ ] **Step 5:** Commit `feat: この PC の鍵を画面から作り直せるようにする`

## 残る制限

- 切断中の相手には、作り直したことが伝わらない(2 節)。
- 作り直せるのは、リモート接続がオンのときだけ(取り消しと同じ)。
- 新しい版の tsumugi が書いた記録を古い版で開いたときも「読めない」になり、作り直すと消える。
- アドレスを直すと、その先の機器にこの PC の証明書が渡る(今のつなぎ直しと同じ。名前と鍵は渡らない)。

## 実機 2 台で見ること(2-3b のあとにまとめて)

1. 入れた側で違うアドレスに直し、切断後につながらないこと。正しく直すと、コードも許可もなしで戻ること。
2. 相手の PC のアドレスを実際に変え(Wi-Fi と有線の切り替えなど)、直して戻ること。
3. 接続中に鍵を作り直し、相手の一覧から消えること。新しいコードでつながること。Mac と Windows の両方で押す。
4. 切断中に作り直し、相手に「切断中」が残り、取り消せること。
5. Windows で、作り直した直後に接続コードを作れること。
