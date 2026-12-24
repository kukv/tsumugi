---
paths:
  - "frontend/src/**/*.{ts,tsx}"
---

# Web Architecture

`frontend/`(React + Vite + TypeScript)のディレクトリ構成、Go から取る状態の扱い、依存の注入。

## Rule

### ディレクトリ

- `features/<ctx>/`: 画面(`Sidebar.tsx`・`AgentsPanel.tsx`・`*Menu.tsx`・`*Pane.tsx`・`*Dialog.tsx`・`CloseWorkspaceSheet.tsx` 等)と、その画面のデータ取得 hooks(`useTree.ts`・`useTimeline.ts`・`useLastSeen.ts` 等)・純粋な補助関数(`workspaceOrder.ts`・`lastSeen.ts`・`closeWorkspace.ts`・`agentNow.ts` 等)。ctx は `workspace` / `task` / `conversation` / `settings`。一緒に変わるものを一緒に置く。
- `app/`: 画面をまたぐもの。シェル(`Shell.tsx`。最後に見ていたワークスペース・タスク・エージェントをツリーから引き、サイドバーと右の欄の開閉、開いているダイアログを state で持ち、ショートカットも受ける。会話ごとの書きかけの文(`features/conversation/drafts.ts`)も持つ)、依存の注入(`AppProviders.tsx`)、`QueryClient` の設定(`queryClient.ts`)、Wails のイベント(`agentEvents.ts` / `useAgentEvents.ts`)、窓の状態(`windowFrame.ts`。全画面かどうかと、全画面の帯が隠す高さ)、Electrobun 版のメッセージの配り先(`electrobunMessages.ts`)とイベント(`electrobunEvents.ts`)と窓の状態(`electrobunWindow.ts`。帯の高さは常に 0)、画面の OS とショートカット(`platform.ts`)、通知(`notice.ts` / `NoticeHost.tsx`)、起動時の警告の帯(`WarningBanner.tsx`)。窓の上端の帯(`TitleBar`)は無い。
- `api/`: `client.ts`(`createApi`・`Api`・`ApiError`)。`frontend/bindings/`(生成物。手で直さない。`desktop-api.md`)を包む。`electrobun.ts`(`createElectrobunApi`)は Electrobun 版の `Api` で、bun への要求の結果(`Result<T>`)を `client.ts` と同じ `ApiError` と一覧の形にそろえる。`contract.ts` は `client.ts` の型と `backend/src/rpc/` の型が食い違わないことを tsc で確かめる。
- `ui/`・`theme/`: 部品とデザイントークン(`web-ui.md`)。窓をつかむ所とつかまない所の style は `ui/drag.ts` の `drag` / `noDrag` を使う(Electrobun 版は `--electrobun-app-region` だけ)。`testing/`: テストと Story で共有する偽の `Api`(`fakeApi.ts`)とサンプルデータ(`samples.ts`)。
- `frontend/bindings/` を import するのは `api/client.ts` だけ。画面向けの型(`WorkspaceView`・`TaskView`・`ItemView` 等)は `api/client.ts` が bindings の型から作って export する(一覧を `T[] | null` でなく `T[]` にしたもの。`Api` が `null` を `[]` にそろえるので、画面は `null` を扱わない)。画面と hook はこの型を `api/client` から import する。`@wailsio/runtime` の `Events` を使うのは `app/agentEvents.ts`(エージェントのイベント)と `app/windowFrame.ts`(窓のイベント)だけで、`Window` を使うのは `app/windowFrame.ts` だけ、`System` を使うのは `app/platform.ts`(`detectPlatform`。`main.tsx` が描く前に 1 回呼ぶ)だけ。画面と hook は `useApp()` から受け取ったものを使う。
- 段階 8 で Wails 版を外すまで、Wails 版(入口 `main.tsx`、`AppProviders`)と Electrobun 版(入口 `main.electrobun.tsx`、`vite build --mode electrobun`)を並べて持つ。Electrobun 版の契約の型の正本は `backend/src/rpc/` で、frontend が backend から読むのはこの型だけ(`import type`。`backend/src/layers.test.ts` が確かめる)。`electrobun/view` を import するのは `main.electrobun.tsx` だけ(ESLint が確かめる)。本物は Hutch の devkit にしか無いので、型は `src/electrobun-view.d.ts` に使う分だけ書き、`vite.config.ts` が electrobun のときだけ devkit に向ける(`npm run build:electrobun` は `tsconfig.electrobun.json` で devkit の本物の型でも確かめる)。Hutch の無い CI でも Wails 版のビルド・テスト・lint が通るようにするため。
- 最後に見ていたワークスペースと、ワークスペースごとのタスクとエージェント(`localStorage` の `tsumugi.lastSeen`)は画面の好みなので、Go に持たせず `useLastSeen.ts` で読み書きする。Go の状態ではないので TanStack Query に載せない。
- ルーターは使わない。1 画面のデスクトップアプリなので、何を表示するかは `Shell.tsx` の state と `useLastSeen` で決める。`App.tsx` は、置き場所が決まるまで(`SettingsView.ready` が偽)、`Shell` の代わりに `features/settings/SetupScreen.tsx` を出す。ワークスペースの並びは Go が返す順のまま出す。

### Go から取る状態は TanStack Query

- Go のデータは `useQuery` で取り、コンポーネントの state に写して持たない。複数の画面で使う取得・更新は `features/<ctx>/` の hook(`useTree.ts` 等)にまとめる。1 つの画面やダイアログでしか使わない呼び出しは、その中で `useQuery` / `useMutation` から `api` を直接呼んでよい。
- 相手は同じ機械の Go なので、クエリも更新も `networkMode: "always"` にし、オフラインでも止めない(既定のままだと、理由が出ず、押した「PR を作る」がつながったときに push する)。つながったら取り直す(`refetchOnReconnect`)。
- クエリのキーは `["tree"]`、`["timeline", agentId]`、`["changes", agentId]`、`["pull-request", agentId]`、`["settings"]`、`["warnings"]`、`["repos"]`、`["location", path]`(置き場所のフォルダを調べた結果)、`["suggested-repo-root"]`、`["close-check", taskId]`(閉じるダイアログと、ワークスペースを閉じるシートを開くたびに調べ直すので残さない)、`["commands", agentId]`(入力欄の「/」の候補。候補を開くたびに取り直す)。キーを足すときはこの一覧に足し、Go 側の変更で古くなるなら `useAgentEvents.ts` の対応にも足す。
- 更新が成功したら、影響するクエリを無効化する(`useMutation` の `onSuccess` で `queryClient.invalidateQueries`)。イベントを待たずに自分の画面はすぐ更新される。
- Go 側で起きた変更(エージェントの出力、状態の変化)は Wails のイベントで無効化する。`agent:event` → `["timeline", agentId]`(`kind` が `turn_end` なら `["changes", agentId]` と `["pull-request", agentId]` も)、`agent:status` → `["tree"]`、`task:changed`(エージェントが増えた、ブランチを切った、表示名が変わった)→ `["tree"]`。`attention:open`(通知が押された)はどのキーも無効にせず、`useAgentEvents` の `onOpen` でシェルの選択を切り替える。イベントとクエリキーの対応は `app/useAgentEvents.ts` に集める。作業中は行ごとにイベントが来るので、同じキーの無効化は 150ms にまとめる。
- 差分と PR(`useOutcome.ts`)は、push やレビュー、CI のようにイベントの来ない変化があるので、右の欄を出しているあいだ 60 秒ごとにも取り直す(窓が隠れているあいだは止まる)。「PR を作る」の進み具合と失敗の理由は、欄を離れても残るよう、`["create-pull-request", agentId]` の mutation のキャッシュから読む(`useMutationState`)。

### ドメインロジックを TS に複製しない

- エージェントの状態、時系列の項目、許可確認の状態は Go が返す値(`AgentView.Status`、`ItemView`)をそのまま使い、TS で組み直さない。画面は返された値を表示文言に変えること(状態 → 「返事待ち」等)と、見た目のまとめ(たたんだ作業の要約)だけを行う。
- 例外は入力欄の即時チェック(ボタンの活性など、使い勝手のためのもの)。判定の正本は Go の検証。

### 依存の注入とエラー

- `api`(`Api`)、`events`(`ConnectAgentEvents`)、`windowFrame`(`ConnectWindowFrame`)、`platform`(`Platform`。`"mac"` / `"windows"`)は `AppProviders` / `AppContextProvider` で渡し、コンポーネントと hook は `useApp()` で受け取る。モジュールのトップレベルで生成したものを直接 import しない。
- テストと Story は `AppContextProvider` に偽の `Api`(`fakeApi`)を渡して差し替える。`events` と `windowFrame` を省くと `noopEvents` / `noopWindow`(何も購読しない)になる。`platform` を省くと `"mac"`。
- Go のエラーは `ApiError`(`code` と、`need_base` の `repo`(見出し)・`repoPath`(本体の絶対パス。選んだリポと突き合わせる)・`candidates`、`fetch_failed` の `repos`・`reasons`)で届く(`error-handling.md`)。画面で個別に扱うのは意味のある場合だけ(例: `need_base` でそのリポの行に元にするブランチを選ぶ欄を出す、`fetch_failed` で取得できなかったリポを `reasons` の理由つきで並べ、外して作り直す)。Go の `message` を読み解いて値を取り出さない。それ以外は `message` をダイアログの中や欄の下に出す。
- 画面をまたいで見せたいアプリ共通の通知は `app/notice.ts` の `showNotice` で出す。画面ごとに通知の仕組みを作らない。

### 画面は部品で組む

- 画面は `frontend/src/ui/` の部品を組み合わせて作り、画面固有のスタイルは配置(レイアウト)に限る。Radix UI を画面から直接 import しない(必要なら `ui/` に部品を足す)。アイコンの `lucide-react` は画面から直接使ってよい。
- 画面には Story(`*.stories.tsx`)を置く(`web-ui.md`)。

## Why

- Go の状態をキャッシュ 1 か所に集め、無効化だけで取り直すと、どの画面も同じデータを見て食い違わない。イベントに中身を載せず取り直すのは、時系列の組み立てを Go の 1 か所に保つため。
- ドメインロジックを TS に書き写すと、Go と規則がずれる。計算は Go の domain の 1 か所に置く。
- 依存を Context で渡すと、テストと Story が Wails のランタイム無しで同じ画面を描ける。

## How to apply

✅ `const { api } = useApp();` を hook の中で使い、`useMutation({ ..., onSuccess: invalidate })`
❌ `tool_use` と `tool_result` を TS で組み合わせて作業のまとまりを作る / 画面ごとに `useState` で一覧を持って手で更新する / 画面から `frontend/bindings/` の関数を直接呼ぶ / `queryKey: [agentId, "timeline"]` のように順を変える。

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.7 節 / [画面の仕立て直し](../../docs/superpowers/specs/2026-12-22-ui-polish-design.md)
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 15・Task 16 / [docs/superpowers/plans/2026-12-22-ui-polish.md](../../docs/superpowers/plans/2026-12-22-ui-polish.md)
- rule: [web-ui](web-ui.md) / [desktop-api](desktop-api.md) / [testing](testing.md)
