---
paths:
  - "backend/**/*.test.ts"
  - "frontend/**/*.test.{ts,tsx}"
---

# Testing

tsumugi のテスト方針。**意味のあるテストだけを書く**。テストの無い型・関数があってよい。

## Rule

### 書くべきテスト

- **値オブジェクトの検証**: 異常系と境界(空文字、`..` を含むブランチ名、絶対パスでないか、フォルダ名に使えない文字があるリポのパス → `ValidationError`)。
- **ビジネスロジック**:
  - 判定(`Task.blockers`、`agent.isRunning`、`guard.decide`)
  - 計算・組み立て(`task.Name` の `dirName`、`task.dirFor`、`timeline.build`)
  - 状態遷移の規則(`agent.next`)
  - 前提崩れのエラー(未コミットがあるタスクを閉じる → `ConflictError`、知らないエージェント → `NotFoundError`)
- **入力の正規化**: パスの正規化・重複の除去・並べ替えなどが効くこと。
- **層の境界の約束**: 不在が `NotFoundError` になり、壊れた行は `NotFoundError` にならないこと(infra)、エラーが正しい `code` になること(main)、保存の後にだけイベントが出ること(app)、層の依存の向き(`backend/src/layers.test.ts`・`domain/boundary.test.ts`)。

### 書かないテスト

- struct が値を保持するだけかの検証、フィールドを返すだけのアクセサ。
- 言語やライブラリが保証する動き。
- ただ生成するだけの関数の戻り値(`newID` が ID を返す 等)。

判断基準は **「この関数が壊れたら使う人が困るか」**。困る(検証・判定・計算・遷移・前提崩れ)なら書き、困らない(保持・転送・自動生成)なら書かない。

### バックエンド(`backend/`)

- `bun:test` で書き、`mise run test`(`hutch test`)で流す。テストはファイルの隣に `*.test.ts` で置く。層ごとの書き方は [ts-domain](ts-domain.md)・[ts-app](ts-app.md)・[ts-infra](ts-infra.md)・[ts-main](ts-main.md) の「テスト」に置く。
- エラーは `instanceof` と `message` で確かめる(`rejects.toBeInstanceOf(ConflictError)`)。
- ファイルを書くテストは一時ディレクトリ(`mkdtempSync(path.join(tmpdir(), "tsumugi-<pkg>-"))`)の下だけを使う。`~/.claude/`、アプリの状態の置き場所(`~/Library/Application Support/dev.kukv.tsumugi/`、`%AppData%\dev.kukv.tsumugi\`)、dotfiles、利用者のワークスペースの置き場所、利用者のリポジトリの本体の checkout に触れない。
- domain: 外部依存なしの単体テスト。
- app: `app/<ctx>/<ctx>test/fake.ts`(`workspacetest` / `tasktest` / `sessiontest` / `orchestrationtest` / `outcometest` / `attentiontest`)のインメモリのフェイクと、イベントを記録する `app/apptest/recorder.ts` の `Recorder` で組む。手順・エラーの素通し・イベントの順を確かめる(業務規則そのものは domain のテストが担う)。app のテストは実際のファイルを触らない。
- infra/filestore: 一時ディレクトリに実際のファイルを書いて確かめる(保存し直して読める、途中で切れた行、壊れた行)。
- infra/git: 本物の git で確かめる。一時ディレクトリに bare の origin と、リポジトリの本体に見立てた clone を作る。
- infra/github: 見本の JSON を返す偽の実行関数(コンストラクタで受ける `run`)に差し替えて確かめる。普段のテストから本物の gh を呼ばず、GitHub に触れない。
- infra/agent/claude: 録画した入出力(`backend/src/infra/agent/claude/testdata/`)と偽のプロセスで確かめる。本物の claude を動かして録り直すのは `backend/scripts/claude-record.ts` で、普段のテストでは流さない(`cd backend && hutch run scripts/claude-record.ts`)。
- 録画を `testdata` に入れるときは、ホームディレクトリのパス、利用者の MCP サーバー名、メールアドレスを残さない(リポは公開されている)。
- テストは macOS と Windows の両方で流す(CI の `ts` の job の `matrix.os`)。
  - テストの中の `/a/b` のような絶対パスは `backend/src/fspathtest/fspathtest.ts` を通す。`fspathtest.abs("/a/b")` は `fspath.Abs`、`fspathtest.path("/a/b")` は `toString()` と比べる期待の文字列(Unix ではそのまま、Windows では `C:\a\b`)。
  - `guard` のテストのパスは書き方そのものを確かめるので、`fspathtest` を通さず文字列のまま書く。
  - OS や環境によって流せないテスト(シンボリックリンクを作れない、Windows だけの振る舞いなど)は `test.skipIf(...)` で飛ばす([ts-infra](ts-infra.md) の「テスト」)。
- main: `marshalError` の `code` と、画面向けの型への変換(空でも `[]`)、受け手が投げないことを確かめる。ロジックの無い委譲だけのメソッドには個別のテストを書かない。

### 画面(`frontend/`)

- Vitest(jsdom)+ Testing Library(`@testing-library/react` / `@testing-library/user-event`)。テストはファイルの隣に `*.test.ts(x)` で置く。
- 画面は `AppContextProvider` に偽の `Api`(`testing/fakeApi.ts`)と偽の `ConnectAgentEvents` を渡して描き、利用者の操作(クリック・入力・キー)と表示で確かめる。実装の内部(state・hook の呼び出し回数)を確かめない。
- 純粋な補助関数は関数単位で確かめる。

### push の前に流す

- バックエンド: `mise run test` / `mise run typecheck`
- 画面: `mise run web-lint` / `mise run web-test` / `cd frontend && npx tsc`(`backend/src/rpc/` を変えたときも、画面の型の食い違いをこれで見つける)

## Why

- 意味のないテストは保守の手間だけを増やし、実装を変えるたびに機械的な追従を強いる。
- 言語が保証する部分のテストは二重の検証にしかならない。
- 「壊れて困るか」で絞ると、テストが規則の仕様書として読める。
- app をフェイクで確かめると速く回せる。git と Claude Code の振る舞いはフェイクでは分からないので、本物の git と、本物の claude の録画で確かめる。録画を分けるのは、本物の claude を動かすと時間とお金がかかり、ログインも要るため。

## How to apply

✅ `expect(() => tk.requireClosable(d)).toThrow(ConflictError)`
❌ `branch.newName("fix-login")` の結果の `toString()` が `"fix-login"` であることだけを確かめる / テストで `homedir()` の下に書く / 普段のテストから本物の `claude` を起動する。

## 関連

- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md)
- rule: [ts-domain](ts-domain.md) / [ts-app](ts-app.md) / [ts-infra](ts-infra.md) / [ts-main](ts-main.md) / [error-handling](error-handling.md) / [web-architecture](web-architecture.md) / [web-ui](web-ui.md)
