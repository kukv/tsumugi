# リモートセッション: 並走の計画

設計書: `docs/superpowers/specs/2026-12-29-remote-session-design.md`

## 考え方

機能を順に積むと、どの作業も前の結果を待つ。先に**境目の約束**(型だけ)を main に入れ、各担当はその約束と偽物を相手に作る。触るファイルを担当ごとに分けるので、PR はどの順でもマージできる。

```
第0波        第1波(5 本が並走)            第2波(3 本が並走)        第3波
             A コアの分離 ──────────┐
             B 接続の手順 ──────────┼→ PC 同士をつなぐ ──┐
約束(リード)→ C 画面 ───────────────┼→ 画面の仕上げ ─────┼→ 通しの確認
             D Linux と WSL の部品 ─┼→ WSL をつなぐ ─────┘
             L 通信路と実機確認 ────┘
```

## 第0波: 約束(リード。小さい PR 1 本)

実行される処理は入れず、型と定数だけを置く。これだけは、第1波の前にマージが要る。

### 画面とバックエンドの約束 `backend/src/rpc/remote.ts`

```ts
export const localMachine = "local"; // 手元の PC の ID
export type MachineView = {
  id: string;
  kind: "local" | "remote" | "wsl";
  name: string; // 見出しに出す名前
  via: string; // WSL なら、中継する PC の ID。無ければ ""
  state: "connecting" | "online" | "offline" | "incompatible" | "denied";
  version: string;
};
export type PeerView = { id: string; name: string }; // この PC の操作を許した相手
export type RemoteSettingsView = { on: boolean; peers: PeerView[]; distros: { name: string; on: boolean }[] };

// どれも、今の要求と同じ Result で返す
export type RemoteRequests = {
  machines: { params: undefined; value: MachineView[] };
  // 手元以外の PC への要求。method と params は TsumugiRPC の要求と同じ
  remoteCall: { params: { machine: string; method: string; params: unknown }; value: unknown };
  remoteSettings: { params: undefined; value: RemoteSettingsView };
  setRemoteAccess: { params: { on: boolean }; value: void };
  startPairing: { params: undefined; value: { code: string; expiresAt: string } };
  pairMachine: { params: { host: string; code: string }; value: void };
  removeMachine: { params: { id: string }; value: void };
  revokePeer: { params: { id: string }; value: void };
  setDistro: { params: { name: string; on: boolean }; value: void };
};

export type RemoteMessages = {
  machineChanged: { id: string }; // 画面は machines を取り直す
  remoteEvent: { machine: string; name: string; payload: unknown }; // 今のメッセージに PC の ID を付けたもの
};
```

失敗の `code` に 2 つ足す: `unavailable`(つながっていないので送っていない)、`unknown_outcome`(届いたか分からない)。

### 通信路と受け手の約束 `backend/src/app/remote/channel.ts`

```ts
// 文字列を順に運ぶ 1 本の通信路。WebSocket、WSL の標準入出力、テストの偽物がこれを満たす。
// onMessage を結ぶ前に届いたものは溜めておき、結んだときに渡す。
export interface Channel {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}
export interface Dialer {
  dial(signal?: AbortSignal): Promise<Channel>;
}

// つながった相手に見せるコア。接続ごとに open する
export interface Endpoint {
  open(push: (name: string, payload: unknown) => void): Session;
}
export interface Session {
  call(method: string, params: unknown): Promise<unknown>; // TsumugiRPC の Result を返す
  close(): Promise<void>;
}
```

### ほかに決めておくこと

- 鍵、許した相手、つなぐ相手は、状態の置き場所の下の `remote/` に置く。エージェントに読ませないのは、このフォルダ。
- つなぐ側の窓が後ろにあるあいだは `setViewing("")` を送る。相手の PC に「窓が前面か」を別に伝える仕組みは作らない。
- 返事待ちは、相手から `notice`(通知の中身と確認の指し方)と `badge`(件数)を `push` で受け取る。

## 第1波: 5 本を同時に進める

| 担当 | 作るもの | 触るファイル(ほかの担当は触らない) | 相手がまだ無いあいだの確かめ方 |
|---|---|---|---|
| **A** コアの分離 | `2026-12-29-remote-session-1-core.md` の全部。PR は 1 本 | `backend/src/main/` の今あるファイルと `core`・`connection`・`desktop`、`app/attention/`、`app/events.ts`、`layers.test.ts`、`backend-architecture.md` | 今のテストと E2E |
| **B** 接続の手順 | 鍵、ペアリング、認証、許す操作の一覧、版の確かめ、生存確認、再接続、二重に実行しない送り直し | 新しい `domain/remote/`、`app/remote/`(`channel.ts` を除く)、`infra/remotestore/` | 偽の `Channel` と偽の `Endpoint` をつなぐ |
| **C** 画面 | PC ごとの区別、見出し、切れたときの帯、リモート接続の設定、ペアリング | `frontend/` の全部 | 偽の `Api` と Storybook |
| **D** Linux と WSL の部品 | Linux の置き場所、キャッシュ、既定のシェル。`remote/` を読ませないガードとサンドボックス。`wsl.exe` を起動して `Channel` にする部品。Linux の CI と実行ファイルのビルド | `infra/{config,shellenv,proc}/`、`infra/agent/`、`domain/{guard,sandbox}/`、新しい `infra/{wsl,stdio}/`、`.github/`、`electrobun.config.ts` | 偽の子プロセス。Linux の CI |
| **L** 通信路と実機確認(リード) | WebSocket の `Channel`、`tailscale serve` の付け外し、実機の確認 2 件(TSUMUGI-19、21) | 新しい `infra/{websocket,tailscale}/`、`docs/design.md`、設計書 | 手元の 2 つのポート。実機は利用者に頼む |

- 約束を変えたくなったら、自分で直さずリードに上げる。リードが決めて、関わる全員に伝える。
- 共有のファイルに要る変更(`docs/design.md` など、担当の外のもの)は、報告に書いてリードが直す。
- C は、つなぐ相手ができるまで、設定の欄を本体の画面に出さない。作りかけを利用者に見せないため。
- 実機の結果が悪くても、変わるのは `Channel` を満たす部品(L か D)だけで、A・B・C は止まらない。

## 第2波: 3 本を同時に進める

第1波の担当が、自分の部品を続けて本体につなぐ(範囲が変わるので spec を送り直す)。

| 担当 | やること | 前提 | 終わると |
|---|---|---|---|
| **B** | コアを `Endpoint` に、つないだ相手を振り分けに結ぶ。受け付けのオンとオフ | A、B、L | **別の PC のタスクを触れる** |
| **D** | 画面なしの入口、Windows 版からの起動と片付け、配布物への同梱 | A、D | **Windows から WSL のタスクを触れる** |
| **C** | 設定の欄を出す。通知とバッジの合計、通知から別の PC の会話を開く | C | 返事待ちに気づける |

- `main/compose.ts` には B と D の両方がつなぐ。先に A が「つなぐ相手の一覧」を受ける引数を用意し、B は `main/remote/`、D は `main/headless.ts` と `main/wsl/` に書く。`compose.ts` への 1 行ずつの結線はリードが行う。
- 受け付けをオンにできるようにするのは、B の認証のテストと、D の `remote/` の保護がマージされてからにする。

## 第3波: 通しの確認(リード)

- 別の PC から、Windows を中継して WSL のタスクを触れるようにする(部品は B と D のものをつなぐ)。
- Mac と Windows の両方向、スリープからの復帰、ネットワークの切り替えを実機で確かめる。
- 全体のレビューを、書いた担当と別のエージェントに頼む。

## 担当とタスク

エージェントは A〜D の 4 体。上限の 5 体には、終わった `tsumugi-2` も数えるので、これで一杯になる。
A は TSUMUGI-18、B と C は TSUMUGI-20、D は TSUMUGI-22、L は TSUMUGI-19 と 21 に当たる。
