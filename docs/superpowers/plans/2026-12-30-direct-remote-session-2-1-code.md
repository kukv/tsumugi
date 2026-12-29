# 別の PC の tsumugi とつなぐ 2-1: 接続コードでつなぐ 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 設定がオンの 2 台が、接続コードで相手を確かめて TLS 1.3 でつながり、つながっている間だけ「接続中」と見える。

**Architecture:** 判断(コード、アドレス、メッセージ、番号の選び方)は `domain/remote`、手順は `app/remote`、TLS と証明書は `infra/remotelink`。鍵と相手は `app/remote` の `Service` がメモリにだけ持ち、保存の境界は作らない。

**Tech Stack:** TypeScript、Bun(`node:tls`・`node:crypto`)、React、TanStack Query

**Spec:** `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`(「出し方」の 2-1)

**PR の分け方:** 大きくなったので 2 つに分ける。どちらも、全体レビュー、安全面だけのレビュー、CI の macOS と Windows の両方が通ってから出す。
| | 範囲 | 条件 |
|---|---|---|
| 2-1a つなぐ仕組み | Task 0〜3 | アプリのどこからも呼ばれず、待ち受けも接続も始まらないことを確かめる |
| 2-1b 画面と配線 | Task 4〜5 | 2-1a が main に入ってから始める。「ディスクに何も書かない」の通しのテスト(Task 4)と、実機 2 台での確認 |

**実行方法:** `superpowers:subagent-driven-development`。Task は並べない。実装と直しは Sonnet、Task ごとのレビューは別の Opus。最後に全体レビューと、それとは別の安全面だけのレビュー(どちらも Opus、実装していない者)。

## Global Constraints
- **ディスクに `remote/` を作らず、鍵、証明書、指紋、合言葉、相手の名前とアドレスを書かない。** ログにも、鍵、合言葉、コード、届いた中身を出さない。
- TLS 1.3 だけ(`minVersion` と `maxVersion` の両方)。`requestCert: true`、`rejectUnauthorized: false`、照合は自前。`session` を渡さない。
- 照合が済むまで何も送らない。例外は、入れた側がサーバーの指紋を確かめたあとに送る合言葉だけ。証明書の CN は `tsumugi` に固定する。指紋が取れない相手は断る。
- 上限: 未確認の接続は同時に 8 本、TCP の接続から照合が済むまで 10 秒、照合が済むまで 1 通 1 KiB、あとは 1 通 64 KiB。照合のあと `hello` を待つのは 10 秒。
- 入れた側の上限: `dial` を始めてから TLS がつながるまで 10 秒(過ぎたら「相手の PC に届きません…」)、`pair` を送ってから `paired` まで 10 秒(過ぎたら「相手の PC に断られました…」)。打ち切ったら接続を残さない。
- 15 秒ごとに `ping` を送り、45 秒何も届かなければ切る。
- ポートは 28460 に固定。待ち受けは IPv4(`0.0.0.0`)で、有効なコードがある間だけ。
- 自動のつなぎ直し、取り消し、アドレスの変更、鍵の作り直しと、そのための空の枠を入れない。相手のタスク、会話、送信も同じ。
- ガードとサンドボックスのコード、依存、起動の仕方、ビルド、リリース、CI の定義、今ある保存データの形、`testdata/` を変えない。
- 鍵と証明書の実物、個人情報、PC 名、手元のパスをコミットしない。署名できなければ止めて報告する。

## 画面の文言
| 場所 | 文言 |
|---|---|
| 設定の説明 | 別の PC の tsumugi とつなぐ機能です。オンにすると、サイドバーに「リモート接続」が出ます。オフにすると、すぐに切断します |
| ダイアログの題と説明 | リモート接続 / 自分の PC だけをつないでください。ほかの人からもらった接続コードは入れないでください。できるのは、つながったことの確認だけです |
| 相手の一覧 | 見出し「相手の PC」、行は「名前 接続中」、0 台なら「つながっている PC はありません」 |
| 一覧の下(いつも出す) | 通信が切れるか、どちらかの tsumugi を終えると切断されます。もう一度つなぐには、新しい接続コードが要ります。自分で切断するには、設定でリモート接続をオフにしてください |
| コードを作る側 | 見出し「この PC につなぐ」、「接続コードを作成」(コードがあれば「接続コードを再作成」)、「コピー」、「10 分以内に、相手の PC で入力してください。使えるのは 1 回だけです」、「この PC のアドレス」、「つながらないときは、ファイアウォールで tsumugi の受信を許可するか、相手の PC で接続コードを作成してください」 |
| コードを入れる側 | 見出し「相手の PC につなぐ」、「アドレス」、「接続コード」、「接続」 |

つながらないときの理由(どれも前に「いまの状態ではできません: 」が付く):
| 場合 | 文 |
|---|---|
| ポートが使われている | ポート 28460 で待ち受けられません。ほかのアプリか、もう 1 つの tsumugi が使っていないか確かめてください |
| 届かない | 相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください |
| 指紋がコードと違う | 接続コードを作成した PC と違います。アドレスを確かめてください |
| 断られた | 相手の PC に断られました。相手の PC で新しい接続コードを作成してください |
| 番号が合わない | 「この PC の tsumugi を更新してください」か「相手の PC の tsumugi を更新してください」 |
| オフ | リモート接続がオフです |

## 通信の決まり(番号 1。2-2 でも変えない)
1 通は JSON 1 行(UTF-8、末尾 `\n`)。知らない `type` と知らない項目は無視し、JSON でない行と上限を超えた行は切断する。

| 順 | 送る側 | 1 通 |
|---|---|---|
| 1 | 入れた側 | `{"type":"pair","version":1,"secret":"<base64url 22 文字>"}`(サーバーの指紋がコードと合ったあと) |
| 2 | 出した側 | `{"type":"paired"}`(合言葉が合ったあと) |
| 3 | 入れた側、次に出した側 | `{"type":"hello","protocols":[1],"name":"<PC の名前>"}` |
| 以後 | 両側 | `{"type":"ping"}` |

- コード: `tsumugi-1-<base64url 64 文字>`(指紋 32 バイト + 合言葉 16 バイト)。貼り付けたときの空白と改行は除く。
- 出した側は、合言葉が合ったら同じ同期の区間でコードを無効にし、待ち受けと残りの未確認の接続を閉じる。合言葉が違えば、理由を返さずに切る(コードは有効のまま)。
- 番号は共通で一番大きいもの。共通が無ければ両側とも切り、最大の番号が小さいほうが更新する側。出した側は `hello` を返してから切るので、入れた側に理由が出る。

## 計画で決めたこと(設計書に無い、私の判断)
- 鍵は、オンにしてから最初にコードを作るか入れるときに作り、オフにするかアプリを終えると捨てる。
- 切れた相手は一覧から消す。「切断済み」の行は残さない(相手がアプリを開き直すと別の鍵になり、古い行がたまるため)。
- 同じ指紋の相手がもう一度つないだら、新しい接続に置き換える。
- 相手の名前は `os.hostname()` から末尾の `.local` を除いたもの。受けた側で制御文字を除き、64 文字で切る。空なら「名前の分からない PC」。
- オフは、止めてから保存する(保存に失敗しても止まったまま)。オンは保存してから始める。

## Review Focus
1. スリープなどで、切断の知らせが来ないまま相手が消える → 45 秒で一覧から消える(Task 3)。
2. つなぎに行く途中や、待ち受けを始める途中でオフにする → あとから接続も待ち受けも残らない(Task 3)。
3. コードが改行入りで貼られる、前後に空白がある → そのまま使える(Task 1)。
4. 同じコードを 2 台がほぼ同時に使う → 1 台だけが通る(Task 3)。
5. 同じ相手がつなぎ直したあとに、古い接続の切断が届く → 新しい接続の行が消えない(Task 3)。

## 手元で確かめられること
`bun test`(`backend/`)、`bun run test`・`lint`・`format:check`・`bunx tsc`(`frontend/`)、`bunx oxfmt --check`。照合は、メモリの中のつなぎ(`node:stream` の `duplexPair`)で手元でも流せる(Bun 1.4.4 と 1.5.0 の macOS で実測。Windows では未確認)。
本物の待ち受け、`hutch`、型検査、型を使う lint、E2E は CI で確かめる。待ち受けのテストは `test.skipIf(!process.env["CI"] && !(await canListen()))` とし、CI では飛ばさずに落とす。

---

### Task 0: ブランチを main に合わせ、文書を置く
- [ ] `origin/main` に早送りする(#149 を含む)。
- [ ] この計画を `docs/superpowers/plans/2026-12-30-direct-remote-session-2-1-code.md` に置く。
- [ ] 設計書を直す。

| 所 | 直したあと |
|---|---|
| つなぎ方の 2 つ目 | 「切断や再起動のあとは」の前に「2-2 からは、」を足す |
| つなぎ方の 3 つ目 | 「…あるあいだだけ待ち受ける。」のあとに「2-1 では、有効なコードがあるあいだだけ待ち受ける。」を足す |
| 鍵の 3 つ目 | 先頭に「2-2 からは、」を足し、末尾に「2-1 では鍵も相手もメモリにだけ持ち、アプリを終えるか設定をオフにすると捨てる。」を足す |
| 鍵の 4 つ目 | 「鍵を作り直す操作を画面に置く(2-3)。押す前に、許した相手のすべてとつなぎ直しになることを示す。」 |
| 接続コードの最後 | 先頭に「2-2 からは、」を足し、末尾に「2-1 で切るには、設定をオフにするかアプリを終える。」を足す |
| 確かめた | 「他人の証明書を名乗り、その鍵を持たない相手は、サーバーが署名の確かめで断る(Bun 1.4.4 と 1.5.0、macOS arm64、メモリの中のつなぎ)。」を足し、「確かめていない」の 1 つ目を消す |
| 出し方の 2 | 下の 3 つに分ける |
| 末尾の文 | 「待ち受けるポートは 28460 に固定する。使われていたら、ほかの番号に変えずに理由を示す。」 |

出し方の 2 の新しい文:
- **2-1.** 接続コードで 2 台をつなぎ、「接続中」と見える。鍵も相手も保存しない。条件: 「確かめた」の内容を自動テストにし、CI の macOS と Windows の両方で通す。共通で一番新しい番号を選ぶ、共通の番号が無ければつながず更新する側を示す、知らない項目を無視する、をテストする。ディスクに何も書かないことをテストする。実機 2 台で確認する。
- **2-2.** 相手を覚え、自動でつなぎ直し、取り消せる。条件: エージェントに `remote/` を読ませない保護が先に main に入っていること。前の形の記録を読めることをテストする。実機 2 台で確認する。
- **2-3.** アドレスだけを直せる。鍵を作り直せる。

(「安全について」の、保護を PR 2 で足すという文は、保護の PR の担当に任せる)
- [ ] Commit `docs: 2 台をつなぐ PR を 3 つに分け、1 つ目の計画を足す`。署名を確かめる。

### Task 1: 判断を `domain/remote` に置く
**Files:** Create `backend/src/domain/remote/remote.ts`(入口)、`code.ts`、`address.ts`、`protocol.ts` と各 `*.test.ts`

**Interfaces(Produces):**
```ts
export type Fingerprint = string & { readonly __brand: "remote.Fingerprint" }; // 小文字の 16 進 64 文字
export function newFingerprint(hex: string): Fingerprint;
export type Address = string & { readonly __brand: "remote.Address" };
export function newAddress(text: string): Address;
export type Code = { readonly fingerprint: Fingerprint; readonly secret: string };
export function newCode(own: Fingerprint, random: Uint8Array): Code; // random は 16 バイト
export function formatCode(c: Code): string;
export function parseCode(text: string): Code;
export const codeLifetimeMs = 600_000;
export class Offer { // 出したコード 1 つ
  constructor(f: { code: Code; expiresAt: Date });
  readonly code: Code;
  accepts(secret: string, now: Date): boolean; // 長さが同じなら、途中で返さず全部の文字を比べる
}
export type Message =
  | { readonly type: "pair"; readonly version: number; readonly secret: string }
  | { readonly type: "paired" }
  | { readonly type: "hello"; readonly protocols: readonly number[]; readonly name: string }
  | { readonly type: "ping" };
export function parseMessage(line: string): Message | "unknown"; // JSON でないか項目の形が違えば ValidationError
export const protocols: readonly number[]; // [1]
export type Negotiated = { readonly kind: "ok"; readonly protocol: number } | { readonly kind: "update"; readonly who: "self" | "peer" };
export function negotiate(own: readonly number[], theirs: readonly number[]): Negotiated;
```

- [ ] **Step 1: テストを書く**
  - `parseCode(formatCode(c))` が元と等しい。改行と空白を挟んでも等しい。
  - `""`・`"abc"`・1 文字欠けたコードは `ValidationError`「入力が正しくありません: 接続コードが正しくありません」。`tsumugi-2-xxxx` は「入力が正しくありません: この tsumugi では読めない形の接続コードです。この PC の tsumugi を更新してください」。
  - `Offer.accepts`: 合う合言葉で期限の 1 ミリ秒前は `true`、期限ちょうどは `false`、違う合言葉と長さの違う合言葉は `false`。
  - `newAddress`: `" 192.168.1.10 "` と `"my-pc.local"` は通る。`""`・`"http://x"`・`"a b"`・`"1.2.3.4:80"`・`"::1"` は「入力が正しくありません: アドレスには、相手の PC の画面に出ている IP アドレス(例: 192.168.1.10)を入れてください。PC の名前で使えるのは、英数字、ハイフン、ピリオド、下線だけです」。
  - `negotiate`: `([1,2,3],[2,3,4])` → 3、`([1],[1])` → 1、`([1],[2,3])` → `self`、`([3,4],[1,2])` → `peer`、`([1],[])` → `peer`。
  - `parseMessage`: 知らない項目を落とす。`{"type":"later"}` は `"unknown"`。`{`・`[]`・`{"type":"hello","protocols":"1"}` は投げ、文に入力の中身を含まない。`name` の制御文字と 65 文字目を落とし、空なら「名前の分からない PC」。
- [ ] **Step 2:** `cd backend && bun test src/domain` → モジュールが無いという理由で FAIL。
- [ ] **Step 3:** 実装する。base64url は `btoa`/`atob` で変える(domain は `node:` を読めない)。
- [ ] **Step 4:** 流して PASS(`boundary.test.ts` も)。
- [ ] **Step 5:** Commit `feat: 接続コードと通信の番号の決まりを足す`。

### Task 2: 証明書と TLS の接続
**Files:** Create `backend/src/app/remote/transport.ts`、`backend/src/infra/remotelink/{certificate,link,host}.ts` と `*.test.ts`、`impostor.test.ts`(テスト専用の最小の TLS 1.3 クライアント。100 行ほど)。Modify `.claude/rules/backend-external.md`(節を 1 つ足すだけ。ガードとサンドボックスの節には触らない)

**Interfaces(Consumes):** Task 1 の `Fingerprint`・`Address`
**Interfaces(Produces):**
```ts
// app/remote/transport.ts
export type Identity = { readonly key: string; readonly cert: string }; // PEM。メモリにだけ持つ
export interface Conn {
  readonly peer: Fingerprint | undefined; // 指紋が取れなければ undefined
  start(onLine: (line: string) => void): void; // 呼ぶまで、届いたものを渡さない
  trust(): void;  // 照合が済んだ印。未確認の枠と 10 秒の上限から外し、1 通の上限を 64 KiB にする
  send(line: string): void;
  finish(): void; // 送ったものを流してから切る(1 秒で諦めてすぐ切る)
  close(): void;  // すぐ切る
  readonly closed: Promise<void>;
}
export interface Transport {
  createIdentity(): Identity;
  fingerprint(i: Identity): Fingerprint;
  // close は待ち受けと、まだ trust していない接続を閉じる。待ち受けられなければ ConflictError
  listen(i: Identity, onConn: (c: Conn) => void): Promise<{ close(): void }>;
  dial(i: Identity, to: Address, signal: AbortSignal): Promise<Conn>; // 届かなければ ConflictError
  addresses(): { name: string; address: string }[];
}
// infra/remotelink/link.ts
export class Tls implements Transport { constructor(o?: { port?: number; host?: string; confirmMs?: number }) } // 既定は 28460、0.0.0.0、10 秒
// 本体とメモリの中のテストが同じ指定と包み方を使う
export function serverOptions(i: Identity): tls.TlsOptions;
export function clientOptions(i: Identity): tls.ConnectionOptions;
export function conn(s: tls.TLSSocket): Conn;
// infra/remotelink/host.ts
export function pcName(): string;
```

- [ ] **Step 1: テストを書く。** 表の各行を、メモリの中と、本物の待ち受け(`127.0.0.1` の空きポート)の両方で流す。

| 相手 | 期待 |
|---|---|
| 正しい証明書 | 両側の `peer` が相手の指紋、`getProtocol()` が `TLSv1.3`、1 行ずつ往復できる |
| 証明書なし | サーバーの `peer` が `undefined` |
| 知らない証明書 | `peer` がその証明書の指紋 |
| TLS 1.2 だけ | `onConn` が呼ばれない |
| 平文(`GET / HTTP/1.1`) | `onConn` が呼ばれず、切れる |
| 他人の証明書 + 自分の鍵 | `onConn` が呼ばれない。同じクライアントで正しい鍵なら呼ばれる |

  - `start` の前に届いた行は渡らず、`start` のあとに順に渡る。細切れに届いても 1 行になる。`trust` の前は 1 KiB、あとは 64 KiB を超えると、改行を待たずに切れる。
  - `dial` の途中で `signal` を取り消すと投げ、つながりかけの接続が残らない(本物の待ち受けでは、TLS に答えない TCP のサーバーで確かめる)。
  - `finish` は、直前に `send` した行を相手に届けてから切る。
  - 証明書: `X509Certificate` の `verify` と `checkPrivateKey` が真、CN が `tsumugi`、2 回作ると指紋が違う。
  - 待ち受けだけ: 使用中のポートと届かない相手は、「画面の文言」の表の文の `ConflictError`(元のエラーは `cause`)。TLS を始めない接続と `trust` しない接続は `confirmMs` で切れる。未確認の 9 本目は切れ、`trust` すると枠が空く。`close` のあとも `trust` 済みの接続は使える。
- [ ] **Step 2:** `bun test src/infra/remotelink` → FAIL。
- [ ] **Step 3:** 実装する。証明書は DER を自前で組む(P-256、ecdsa-with-SHA256、有効期間 2020-01-01〜9999-12-31)。鍵、署名、乱数は `node:crypto`。`dial` は IPv4 に限る。`addresses` は `os.networkInterfaces()` の内部でない IPv4 から `169.254.` を除く。
- [ ] **Step 4:** PASS。手元で飛んだ件数を控える。
- [ ] **Step 5:** `backend-external.md` に節「別の PC との通信」を足す: TLS 1.3 だけ / 照合が済むまで、届いた中身を処理せず何も渡さない / 指紋が取れなければ断る / 鍵、合言葉、コード、届いた中身をログに出さない / 番号を伝え合う形は変えない。
- [ ] **Step 6:** Commit `feat: 互いの証明書を確かめられる TLS 1.3 の接続を足す`。

### Task 3: つなぐ手順(`app/remote`)
**Files:** Create `backend/src/app/remote/{service,link}.ts`、`remotetest/fake.ts`(メモリの中の `Transport` と、進められる時計)、`service.test.ts`、`backend/src/app/settings/remoteswitch.ts`。Modify `app/events.ts`(`RemoteChanged`)と、その網羅に要る所(`app/attention/watcher.ts`、`main/publisher.ts` と `publisher.test.ts`、`rpc/schema.ts` の `remoteChanged: Record<string, never>`、画面の `app/electrobunMessages.ts` の配り口)

**Interfaces(Consumes):** Task 1 の全部、Task 2 の `Transport`・`Conn`・`Identity`
**Interfaces(Produces):**
```ts
export type Deps = {
  readonly transport: Transport; readonly publisher: Publisher; readonly now: () => Date;
  readonly random: (bytes: number) => Uint8Array; readonly name: string;
  readonly after: (ms: number, fn: () => void) => () => void; // 戻り値で取り消す
};
export type Status = {
  readonly code: string | undefined;
  readonly addresses: readonly { readonly name: string; readonly address: string }[]; // コードが無ければ 0 件
  readonly peers: readonly { readonly fingerprint: Fingerprint; readonly name: string }[]; // つながった順
};
export class Service implements RemoteSwitch {
  start(): void; // オンにする。待ち受けも鍵の用意もしない
  stop(): void;  // 同期で、待ち受け、接続、タイマー、コード、鍵を全部捨てる
  status(): Status;
  issueCode(): Promise<void>;
  connect(to: Address, code: Code): Promise<void>; // 相手の hello を受けるまで待つ
}
// app/settings/remoteswitch.ts
export interface RemoteSwitch { start(): void; stop(): void }
```
待つのは `listen` と `dial` と相手の返事だけで、状態は同期の区間で変える。`issueCode` どうしは `Serial` で並べる。`stop` は世代を進め、待ちから戻った仕事は、世代が違えば開いたものを閉じて「リモート接続がオフです」を投げる。

- [ ] **Step 1: テストを書く**(偽物で 2 組をつなぐ)
  - コードを出して入れると、両側の `peers` に相手の名前が出て、`connect` が終わる。
  - 使ったコード、期限切れのコード、作り直す前のコードは通らず、出した側は 1 行も送らない。同じコードを 2 台が同時に使うと、通るのは 1 台。
  - 指紋の無い相手、違う合言葉、`version` が 2 の `pair`、`pair` でない 1 通目(`hello`・`ping`)、JSON でない行 → **1 行も送らずに切る**(偽物の `sent` が `[]`)。そのあとも正しい相手はつながる。
  - 入れた側は、サーバーの指紋がコードと違えば 1 行も送らない。理由は「画面の文言」の表の文と丸ごと比べる(`paired` の前に切れた、オフ、番号 `[2]` の相手、番号 `[]` の相手も同じ)。
  - 自分のコードは「入力が正しくありません: この PC で作成した接続コードです。相手の PC で入力してください」。
  - 待ち受け: オンにしただけでは始まらず、鍵も作らない。コードを作ると始まり、使われるか 10 分たつと止まる。入れる側は待ち受けない。ポートが使えなければ `issueCode` が投げ、コードを残さない。もう一度押せば試せる。
  - 入れた側の上限: `dial` が 10 秒返らなければ `signal` で取り消し、「届きません」の文で投げる。`pair` のあと 10 秒 `paired` が来なければ接続を閉じ、「断られました」の文で投げる。どちらも、そのあとに接続とタイマーが残らず、`peers` は空のまま。遅れて返った `dial` の接続も閉じる。
  - 45 秒何も来ないと切れて `peers` から消える。`ping` が来ていれば残る。切れたあと、つなぎ直しに行かない(`dial` の回数が増えない)。
  - 同じ相手がもう一度つなぐと行は 1 つのままで、古い接続の `closed` があとから届いても消えない。
  - `stop`: `listen` の途中、`dial` の途中、`paired` 待ち、接続中のどれでも、そのあと接続も待ち受けもタイマーも残らない。もう一度 `start` してコードを作ると、指紋が前と違う。
  - 変わるたびに `RemoteChanged` を発行し、`main/publisher.ts` が `remoteChanged` として `{}` を送る。
  - `console` を見張り、失敗の各場合で鍵、合言葉、コード、届いた中身がログに出ない。
- [ ] **Step 2:** `bun test src/app` → FAIL。
- [ ] **Step 3:** 実装する。1 本の接続の手順(`pair`、`hello`、`ping`)は `link.ts`、コードと一覧とオンオフは `service.ts`。
- [ ] **Step 4:** PASS。
- [ ] **Step 5:** Commit `feat: 接続コードで相手を確かめてつなぐ`。

### Task 4: 契約と配線
**Files:** Modify `backend/src/rpc/{views,schema}.ts`、`app/settings/service.ts` と `service.test.ts`(`Deps` に `RemoteSwitch` を足し、`setRemote` で切り替える)、`main/{service,rpc,compose,shutdown}.ts` と各テスト、`.claude/rules/backend-architecture.md`(終わり方の順)、画面の `api/{client,electrobun}.ts`、`app/{agentEvents,electrobunEvents,queryKeys,useAgentEvents}.ts` と各テスト、`testing/{fakeApi,samples}.ts`。Create `backend/src/main/remotelink.test.ts`

**Interfaces(Produces):**
```ts
export type RemoteView = { code: string; addresses: { name: string; address: string }[]; peers: { id: string; name: string }[] };
remoteStatus: Request<undefined, RemoteView>;
issueRemoteCode: Request<undefined, void>;
connectRemote: Request<{ address: string; code: string }, void>;
// main/compose.ts の System に足す。本物は new Tls()
readonly transport: Transport;
```

- [ ] **Step 1: テストを書く**
  - `rpc.test.ts` と `electrobun.test.ts` の表に 3 行。`useAgentEvents` は `remote` のキーを無効にする。コードも相手も無ければ `code: ""`、`addresses: []`、`peers: []`。
  - 設定の `Service`: `setRemote(false)` は `stop` → 保存、`setRemote(true)` は保存 → `start`。保存に失敗すると、オンは始めず、オフは止まったまま投げる。
  - `address.test.ts`: 断るときの文を Task 1 の新しい文に直す(受け付ける範囲は変えない)。
  - `shutdown.test.ts`: リモート接続を最初に止める。それが投げても残りを流す。
  - `remotelink.test.ts`: `compose` を 2 つ、別の一時ディレクトリで組む。**偽の `Transport`(手元でも流れる)と、本物の `Tls`(CI の両 OS で必ず流れる)の両方で**、次を確かめる。
    - オンで起動し、コードでつなぐと、両方に相手が出る。片方で `setRemote(false)` にすると両方から消える。
    - **つないだあとと切ったあとに、両方の置き場所のファイルを全部読む。`remote` フォルダが無く、`remote.json` は `{"enabled":true}` か `{"enabled":false}` のままで、どのファイルにも鍵、証明書、指紋、合言葉、相手の名前、アドレスが無い。**
    - オフ(初期値)で起動すると、`issueRemoteCode` と `connectRemote` は `conflict` で断られ、`remoteStatus` は空で、`listen`・`dial`・`createIdentity` は 0 回。`remoteChanged` は 1 通も送らず、置き場所にファイルが増えない。
    - 本物だけ: オフにしたあと、ポートへの接続が断られる。黙ったまま `pair` を送らない相手は、時間が過ぎると切られる。
- [ ] **Step 2:** FAIL を確かめる。
- [ ] **Step 3:** 実装する。`remoteEnabled()` が真のときだけ `compose` の中で `start` を呼ぶ。
- [ ] **Step 4:** `backend-architecture.md` の終わり方を「リモート接続を止める → `stopAll` → 見張りを閉じる → publisher を切る」に直す。
- [ ] **Step 5:** `cd backend && bun test`、`cd frontend && bun run test && bunx tsc && bun run lint` → PASS。
- [ ] **Step 6:** Commit `feat: リモート接続の状態と操作を画面との契約に足す`。

### Task 5: 画面
**Files:** Create `frontend/src/features/remote/{RemoteDialog.tsx,RemoteDialog.stories.tsx,RemoteDialog.test.tsx,useRemote.ts}`。Modify `features/workspace/Sidebar.tsx`(行を 1 つ)、`app/{Shell,ShellDialogs}.tsx`、`app/useShellDialog.ts`、`features/settings/SettingsDialog.tsx`(説明文)、`docs/design.md` 6.7 節

- [ ] **Step 1: テストを書く**(役割と名前で引く)

| テスト | 確かめること |
|---|---|
| オフ(初期値)ならサイドバーに出さない | 「リモート接続」のボタンが無く、`remoteStatus` が 0 回。オンならボタンからダイアログが開く |
| コードを作成すると、コードとアドレスが出てコピーできる | `issueRemoteCode` 1 回、`copyText` にコード |
| コードが無くなったら消える | 取り直した `code` が `""` ならコードとアドレスの欄が無い |
| アドレスとコードを入れて接続する | `connectRemote` に入れた値。成功で欄が空になる |
| つながらなければ理由を出し、入れた値を残す | `ApiError` の文が `alert` に出る |
| どちらかが空なら「接続」を押せない | 無効 |
| 待っているあいだ「接続」を二重に押せない | `connectRemote` が返るまでボタンは無効で、もう一度押しても、欄で Enter を押しても 1 回だけ |
| つながっている相手を「接続中」と出し、いなければそう出す | 名前と「接続中」。0 台なら「つながっている PC はありません」 |
| 切れたら新しいコードが要ることと、切り方を、いつも出す | 「画面の文言」の「一覧の下」の文 |

- [ ] **Step 2:** FAIL → **Step 3:** 「画面の文言」で実装する。塗りの青は「接続」だけ。
- [ ] **Step 4:** テスト、`bunx tsc`、`lint`、`format:check` → PASS。Story は「通常」「空」「読み込み失敗」「コードを作成した」「つながらない」。
- [ ] **Step 5:** `docs/design.md` 6.7 節の設定の行の「まだ何も起きない」を直し、「リモート接続のダイアログ」の行を足す。
- [ ] **Step 6:** Commit `feat: リモート接続の画面で 2 台をつなぎ、接続中かを見られるようにする`。

### Task 6: 確かめて PR を作る(2-1a と 2-1b のそれぞれで行う)
- [ ] 2-1a だけ: `src/main/index.ts` から束ねたコードに、`app/remote/service.ts` と `infra/remotelink` が入らないことを確かめる。
- [ ] 手元で流せるコマンドを全部流す。差分に `package.json`・`bun.lock`・`.github/`・`mise.toml`・`testdata/`・`domain/guard`・`domain/sandbox`・`infra/agent`・`infra/filestore` が出ないこと、鍵の実物と個人情報が無いことを確かめる。
- [ ] 全体レビュー(Opus)と、安全面だけのレビュー(別の Opus)。後者の観点は、照合の前に渡るもの、オフのあとの復活、ディスクとログ、上限、待ち受けの範囲。直しは Sonnet がテストを先に足して行う。採らない指摘は理由を報告する。
- [ ] push して PR を作る。マージはしない。
- [ ] **終わりの条件:** CI の全部の job が通り、macOS と Windows の両方のログで、待ち受けのテスト(`infra/remotelink`、2-1b では `main/remotelink.test.ts` も)が飛ばずに流れたことを確かめてから報告する。2-1b では実機の手順を添える。

## 2-2 と 2-3(範囲だけ。計画は前の PR がマージされてから作り、`ws_spec` で送る)
| | 範囲 | 条件 | 引き継ぐ型 |
|---|---|---|---|
| 2-2 | 鍵と相手を `remote/` に保存する。コードなしで自動でつなぎ直す。相手ごとの状態を出し、取り消せる | 2-1b と保護の PR が main に入っていること | `Identity`、`Transport`、`Conn`、`Code`、`Offer`、`Message`(番号 1 のまま)、`negotiate`、`Service` |
| 2-3 | アドレスだけを直せる。鍵を作り直せる | 2-2 が main に入っていること | 2-2 の保存の境界と相手の記録 |

2-2 で捨てるのは、切れたら忘れる処理とそのテスト、「新しい接続コードが要ります」の文、「ディスクに書かない」テスト。

## 実機 2 台での確認(2-1b の報告に添える下書き)
ふだんの tsumugi のデータのままでよい。
1. 両方に新しい版を入れ、「設定」で「リモート接続」をオンにする。OS が通信の許可を聞いたら許す。
2. Mac でコードを作成し、Windows でアドレスとコードを入れる。両方に相手の名前と「接続中」が出る。
3. Windows の tsumugi を終える。Mac の一覧から消える。Windows を開き直しても、自動ではつながらない。
4. 向きを逆にして 2 を行う(Windows でコードを作成する)。
5. Mac の設定でオフにする。Windows の一覧からすぐ消え、Mac のサイドバーから「リモート接続」が消える。
6. Windows もオフに戻す。
