---
paths:
  - "frontend/src/**/*.{ts,tsx}"
---

# Web Architecture

## Rule

### ディレクトリ

- `features/<ctx>/`: 画面と、その画面の hook・補助関数。一緒に変わるものを一緒に置く。
- `app/`: 画面をまたぐもの(シェル、依存の注入、`QueryClient`、bun からのイベント)。
- `api/`: バックエンドのクライアント(`Api`・`ApiError`・画面向けの型)。
- `ui/`・`theme/`: 部品とトークン([web-ui](web-ui.md))。`testing/`: テストと Story の偽物。
- 契約の型は `backend/src/rpc/` から `import type` でだけ読み、`api/client.ts` が出し直す。画面と hook は `api/client` から読む。
- `electrobun/view` を読むのは `main.tsx` だけ(Oxlint が確かめる)。
- 画面の好み(最後に見ていたもの、lastSeen)は `localStorage` に置く。バックエンドにも TanStack Query にも置かない。ルーターは使わない。

### バックエンドの状態は TanStack Query

- バックエンドのデータは `useQuery` で読み、コンポーネントの state に写さない。複数の画面で使う取得と更新は `features/<ctx>/` の hook にまとめる。1 つの画面でしか使わない呼び出しは、その中で `useQuery`/`useMutation` から `api` を直に呼んでよい。
- 相手は同じ機械の bun なので、クエリも更新も `networkMode: "always"` にし、オフラインでも止めない。つながったら取り直す(`refetchOnReconnect`)。
- 更新が成功したら、影響するクエリを無効化する。
- バックエンドで起きた変化は、bun からのイベントで無効化する。イベントとクエリキーの対応は `app/useAgentEvents.ts` だけに置く。バックエンドの変化で古くなるキーを足したら、そこにも足す。
- クエリキーは `app/queryKeys.ts` の `queryKeysFor(machine)` だけで作り、部品では `useApp()` の `keys` を使う。手元の PC は `[名前, ID]` の順にし、手元以外は前に `["machine", PC の ID]` を付ける。

### PC ごとに分ける

- 触る PC は `MachineScope` で決め、部品に PC の ID を配らない。
- PC ごとに分ける `localStorage` のキーは `storageKey` で作る。手元のキーは変えない。

### ドメインロジックを TS に写さない

- 状態、時系列の項目、許可確認の状態はバックエンドが返す値をそのまま使う。画面がするのは、表示の文言への変換と見た目のまとめだけ。
- 例外は入力の事前の確かめ(ボタンの活性など)。判定の正本はバックエンド。

### 依存の注入とエラー

- `api` などの依存は `AppContextProvider` で渡し、`useApp()` で受け取る。モジュールの一番外の段で作った singleton を import しない。
- `ApiError` は、意味のあるときだけ `code` で分ける([error-handling](error-handling.md))。`message` を解析して値を取り出さない。ほかは `message` をそのまま出す。
- アプリ全体の知らせは `app/notice.ts` の `showNotice` だけで出す。画面ごとに仕組みを作らない。

### 型と書き方

- 区分、判別共用体、使われないコードの決まりは [typescript](typescript.md) が持つ。

### 画面は部品で組む

- 画面は `ui/` の部品で組み、画面のスタイルは配置だけにする(Radix は [web-ui](web-ui.md))。`lucide-react` のアイコンは画面から直に使ってよい。
- 画面ごとに Story を置く([web-ui](web-ui.md))。

## Why

- バックエンドの状態をキャッシュ 1 か所に集めて無効化で取り直せば、どの画面も同じデータを見る。イベントに中身を載せないので、時系列の組み立てはバックエンドの 1 か所に残る。
- `networkMode` が既定のままだと、オフラインと見なされたとき理由も出ずに止まり、押した操作がつながったときに走る。
- `message` を解析すると、文言を変えただけで画面が壊れる。値が要るなら `ApiError` のフィールドで渡す。
- ドメインロジックを画面に写すと、バックエンドと規則がずれる。
- 依存を Context で渡せば、テストと Story が窓無しで同じ画面を描ける。

## How to apply

- [ ] バックエンドのデータを `useState` に写していないか
- [ ] 新しいクエリキーを `queryKeysFor` に足したか。バックエンドの変化で古くなるなら `useAgentEvents.ts` に足したか
- [ ] `useMutation` の成功で無効化しているか
- [ ] `tool_use` と `tool_result` の組み合わせなど、ドメインの判断を TS で組み直していないか
- [ ] `message` から値を取り出していないか
- [ ] 画面から `electrobun/view` を直接読んでいないか

## 関連

- [typescript](typescript.md) / [web-ui](web-ui.md) / [rpc-api](rpc-api.md) / [error-handling](error-handling.md) / [testing](testing.md)
- [docs/design.md](../../docs/design.md) 6.7 節
