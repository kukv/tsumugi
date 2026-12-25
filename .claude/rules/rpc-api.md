---
paths:
  - "backend/src/rpc/**"
  - "backend/src/main/{service,views,errors,publisher}.ts"
  - "frontend/src/api/**"
---

# RPC API

画面との契約(`backend/src/rpc/`)と、画面から呼ばれるサービスの書き方。

## Rule

### 契約が正本

- 画面との契約の正本は `backend/src/rpc/`(`schema.ts` の `TsumugiRPC` と、`views.ts` の画面向けの型)。画面から呼ぶ操作・渡す値・返す値を変えるときは、まずここを書き換える。生成の手順は無い。
- 画面は `rpc/` を `import type` で直接読む(`frontend/src/api/client.ts` が `views.ts` を `import type * as rpc` で読む)。`frontend/src/api/contract.ts` が、画面の `Api` のメソッドと `TsumugiRPC` の要求の食い違いを tsc で見つける。画面の側の実装は `frontend/src/api/electrobun.ts`(要求)、`app/electrobunMessages.ts`・`electrobunEvents.ts`・`electrobunWindow.ts`(メッセージ)、`main.tsx`(`Electroview` につなぐ)。
- `rpc/` は型と定数だけを置き、`rpc/` の外(npm と `node:` も)を import しない(`backend/src/layers.test.ts` が確かめる)。要求の上限 `maxRequestTime` は `Infinity`(`schema.ts`)。
- 要求の結果は `Result<T>`(`{ ok: true; value } | { ok: false; error: ApiErrorBody }`)で返す。エラーは `main/errors.ts` の `errorMarshaler` が作る `{ code, message, … }` に揃える(変換は [error-handling](error-handling.md)、受け手は [ts-main](ts-main.md))。

### サービスのメソッド

- `main/service.ts` の `Service` が画面から呼べるメソッドを持つ(名前は `TsumugiRPC` の要求と同じ)。画面向けの型と変換は `views.ts`、エラーの変換は `errors.ts`、イベントの送り出しは `publisher.ts`、OS の通知と Dock のバッジは `notifier.ts`、エージェントの起動の組み立ては `spec.ts` に置く。
- メソッドは薄く保つ: 画面から来た `string` を `newXxx` / `parseID` で値オブジェクトにする(検証エラーはそのまま投げる)→ app を呼ぶ → 画面向けの型(`TaskView` 等)に詰める。業務判定を書かない。
- 引数と戻り値は画面向けの型と `string` / `boolean` / `number` / `string[]` にする。domain と app の型を契約に出さない。
- エラーは投げるだけ。`code` への変換は `errorMarshaler` に任せる。
- `settings()` / `saveLocations` は設定のメソッド。`saveLocations` はワークスペースの置き場所を作って置き場所を保存し、まだなら既存のワークスペースを取り込む。`SettingsView.ready` が偽の間、画面は初回の設定画面だけを出す。取り込み(`infra/workspacedir`)は `.git` のあるフォルダをワークスペースにせず、画面はワークスペースの置き場所の中にリポジトリがあれば「始める」「保存」を押せなくする(リポジトリの数は画面だけで確かめ、バックエンドは見ない)。
- `repos()` は置き場所の下で見つかったリポジトリを、選べないものも理由(`problem`)つきで返す。`path`(本体の絶対パス)が `CreateTaskInput` に渡す値で、`label` は置き場所からの見出し。置き場所が決まる前は `[]`。
- `checkLocation(path)` はフォルダがあるかとリポジトリの数を返す(無いフォルダはエラーにしない)。`suggestedRepoRoot()` は置き場所の候補(`ghq root`。分からなければ空)、`pickFolder()` は OS のフォルダ選択で選んだ絶対パス(取り消したら空)を返す。
- `AgentView.repo` は置き場所からの見出し、`AgentView.repoPath` は本体の絶対パス(リポを選ぶ画面と突き合わせる)。オーケストレーターはどちらも空。
- `closeWorkspace(name, removeDir)` はワークスペースを閉じる。中にタスクが残っていれば `ConflictError`(閉じない)。`removeDir` が真で、ディレクトリの中がリンクと空の `tasks/` だけなら消す。ほかのファイルがあれば消さず、`WorkspaceClosedView` の `dirKept` と `dir` で返す。画面は先に、タスクごとに `closeTask` を呼ぶ。
- `renameTask(taskId, title)` はタスクの表示名を変える(ブランチ名と作業ディレクトリは変えない)。前後の空白は落とし、空なら表示名を外してタスク名の表示に戻す。制御文字と 100 文字超は `ValidationError`。保存のあと `taskChanged` を送る。
- `commands(agentId)` はそのエージェントで使えるスラッシュコマンドとスキル。自分の一覧が無ければ最後に取れた一覧、それも無ければ `[]`。ID の形が悪いときだけエラー。
- `TaskView.name` は作ったときのタスク名(ブランチ名ではない。ブランチ名は `AgentView.branch` で、まだ切っていなければ空)、`TaskView.title` は画面に出す表示名(付けていなければ `name` と同じ。domain の `Task.displayName` が決める)。
- `changes(agentId)` / `pullRequest(agentId)` / `createPullRequest(agentId)` は成果欄のメソッド。どれも、オーケストレーターの ID か、まだブランチの無いエージェントの ID なら `ConflictError`。
  - `changes` は `origin/<base>` からのコミット済みの差分の量と、未コミットのファイルの数を返す(fetch はしない)。`canOpenPullRequest` は進んだコミットがあるかだけで、PR がもうあるかは見ない。
  - `pullRequest` はエージェントのブランチの PR と、レビューと CI のまとめを返す。PR が無いのはエラーにせず、`exists` を偽にしてほかの項目を空にする。エージェントを作るより前の PR は無いものとして扱う(domain の `outcome.pick` が選ぶ)。GitHub のリポジトリでなければ、エラーにせず `notHosted` を真にする(`exists` は偽)。
  - `createPullRequest` は push してから PR を作る。進んだコミットが無いとき、PR がもうあるとき(マージ済みと閉じたものも含む)、GitHub のリポジトリでないときは、push せずに `ConflictError`。確かめたあとにコミットが消えたときも `ConflictError` だが、ブランチは push 済みのまま残る。イベントは出さないので、画面が取り直す。

### 派生値はバックエンドで計算して返す

- エージェントの状態、時系列の項目(作業のまとまり、道具の入力と出力の対応)、許可確認の状態(`pending` / `allow` / `deny` / `expired`)は domain(`agent.Status`、`timeline.build`)で計算し、画面向けの型(`AgentView.status`、`ItemView`)に入れて返す。画面に計算させない。
- 新しい派生値が要るときも、domain に足して返す。

### 一覧は空でも `[]`

- 画面向けの型の一覧(`agents`、`repos`、`tasks`、`tools` など)は、0 件でも `[]` で返す。`null` や `undefined` にしない。

### 画面へのメッセージ

- 記録や状態の変化は `main/publisher.ts` の `Publisher`(`app.Publisher` の実装)だけが画面に送る(`TsumugiRPC` の `webview.messages`)。`AgentEventAppended` → `agentEvent` に `{ agentId, kind }`、`AgentStatusChanged` → `agentStatus` に `{ agentId, status }`、`TaskChanged`(`ws_spawn` でエージェントが増えた、`ws_branch` でブランチを切った、ソロから昇格した、表示名が変わった)→ `taskChanged` に `{ taskId }`(画面はツリーを取り直す)。
- OS の通知が押されたら、窓を前面に出してから `attentionOpen` に `{ taskId, agentId, requestId }`(`notifier.ts` の `requestData`)を載せて送る(`compose.ts` が `Notifier` の `onOpen` で結ぶ)。画面はその確認の位置を開く。
- 窓の大きさが変わるたびに、`main/electrobun.ts` が `windowFrame` に `{ fullscreen }`(`isFullScreen()` の値)を載せて送る。画面(`frontend/src/app/electrobunWindow.ts`)はこれを窓の状態にし、全画面の帯が隠す高さ(`covered`)は Electrobun から分からないので常に 0 にする。
- app の出来事のメッセージには ID と種類だけを載せ、中身は載せない。画面はクエリを無効化して取り直す(時系列の組み立てを domain の `timeline.build` の 1 か所に保つため)。

## Why

- 契約を `rpc/` の型 1 つに決めて画面が `import type` で読めば、バックエンドと画面の食い違いが型検査で見つかる。生成の手順が無いので、生成し忘れも起きない。
- 派生値をバックエンドで計算すると、ロジックが domain の 1 か所に保たれ、画面に同じ規則を書き写さずに済む。
- サービスのメソッドにロジックを置かないことで、画面との境界の都合と業務の規則が混ざらない。

## How to apply

✅ `rpc/views.ts` の型を変える → `main/views.ts` の変換を直す → 画面を直す → `mise run typecheck` と `cd frontend && npx tsc` で食い違いが無いことを確かめる
❌ 画面の側に契約の型を写して持つ / サービスのメソッドで状態の文言や許可確認の状態を決める / `task.Task` をそのまま返して契約に domain の型を出す / 一覧を `undefined` のまま返す。

## 関連

- 設計: [docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md](../../docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md) 5.4 節
- 実装計画: [docs/superpowers/plans/2026-12-22-ui-redesign.md](../../docs/superpowers/plans/2026-12-22-ui-redesign.md)(`closeWorkspace`) / [docs/superpowers/plans/2026-12-22-ui-polish.md](../../docs/superpowers/plans/2026-12-22-ui-polish.md)(`renameTask`)
- rule: [error-handling](error-handling.md) / [ts-main](ts-main.md) / [ts-infra](ts-infra.md) / [web-architecture](web-architecture.md)
