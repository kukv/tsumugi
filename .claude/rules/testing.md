---
paths:
  - "**/*_test.go"
  - "frontend/**/*.test.{ts,tsx}"
---

# Testing

tsumugi のテスト方針。**意味のあるテストだけを書く**。テストの無い型・関数があってよい。

## Rule

### 書くべきテスト

- **値オブジェクトの検証**: 異常系と境界(空文字、`..` を含むブランチ名、絶対パスでないか、フォルダ名に使えない文字があるリポのパス、`{script}` を含まないターミナルのコマンド → `domain.ErrValidation`)。
- **ビジネスロジック**:
  - 判定(`Task.Blockers`、`Status.IsRunning` / `CanSend`、`guard.Decide`)
  - 計算・組み立て(`task.Name` の `DirName`、`task.DirFor`、`timeline.Build`、`TerminalCommand.Expand`)
  - 状態遷移の規則(`Status.Next`)
  - 前提崩れのエラー(未コミットがあるタスクを閉じる → `domain.ErrConflict`、知らないエージェント → `domain.ErrNotFound`)
- **入力の正規化**: `filepath.Clean`・重複の除去・並べ替えなどが効くこと。
- **層の境界の約束**: 不在が `ErrNotFound` に包まれ、壊れた行は `ErrNotFound` にならないこと(infra)、エラーが正しい `code` になること(desktop)、保存の後にだけイベントが出ること(app)。

### 書かないテスト

- struct が値を保持するだけかの検証、フィールドを返すだけのアクセサ。
- 言語やライブラリが保証する動き(ゼロ値、コピー、生成コードの中身)。
- ただ生成するだけの関数の戻り値(`NewID` が ID を返す 等)。

判断基準は **「この関数が壊れたら使う人が困るか」**。困る(検証・判定・計算・遷移・前提崩れ)なら書き、困らない(保持・転送・自動生成)なら書かない。

### Go

- 標準の `testing` で書き、エラーは `errors.Is(err, domain.ErrConflict)` で確かめる。アサーションライブラリは入れていない。
- ファイルを書くテストは `t.TempDir()` の下だけを使う。`~/.claude/`、アプリの状態の置き場所(`~/Library/Application Support/tsumugi/`、`%AppData%\tsumugi\`)、利用者のワークスペースの置き場所、利用者のリポジトリの本体の checkout に触れない。
- domain: 外部依存なしの単体テスト。
- app: `app/<ctx>/<ctx>test`(`workspacetest` / `tasktest` / `sessiontest` / `orchestrationtest` / `outcometest`)のインメモリのフェイクと、イベントを記録する `apptest.Recorder` で組む。手順・エラーの素通し・イベントの順を確かめる(業務規則そのものは domain のテストが担う)。app のテストは実際のファイルを触らない。
- infra/filestore: `t.TempDir()` に実際のファイルを書いて確かめる(保存し直して読める、途中で切れた行、壊れた行)。
- infra/git: 本物の git で確かめる。`t.TempDir()` に bare の origin と、リポジトリの本体に見立てた clone を作る。
- infra/github: 見本の JSON を返す偽の実行関数に差し替えて確かめる。普段のテストから本物の gh を呼ばず、GitHub に触れない。
- infra/claude: 録画した入出力(`internal/infra/claude/testdata/*.jsonl`)で確かめる。本物の claude を動かして録画するテストは `//go:build record` で分け、普段の `go test ./...` では流さない(`go test -tags record -run TestRecord ./internal/infra/claude/`)。
- 録画を `testdata` に入れるときは、ホームディレクトリのパス、利用者の MCP サーバー名、メールアドレスを残さない(リポは公開されている)。
- 外部コマンド(git 等)が無い環境で流れないテストは `t.Skip` する。
- テストは macOS と Windows の両方で流す(CI の `windows` の job。`-race` は cgo が要るので付けない)。
  - テストの中の `/a/b` のような絶対パスは `internal/fspathtest` を通す。`fspathtest.Abs(t, "/a/b")` は `fspath.Abs`、`fspathtest.Path("/a/b")` は `.String()` と比べる期待の文字列(Unix ではそのまま、Windows では `C:\a\b`)。JSON の中に入れるパスは `json.Marshal` した値を使う(Windows の `\` を逃がす)。
  - `guard` のテストのパスは書き方そのものを確かめるので、`fspathtest` を通さず文字列のまま書く。
  - `sh` のスクリプトで偽のコマンドを作るテストは、Windows では `t.Skip` するか、Windows 用のテスト(`xxx_windows_test.go`)を別に置く。シンボリックリンクを作るテストは、作れなければ `t.Skip` する。
- desktop: `MarshalError` の `code` と、画面向けの型への変換(空でも `[]`)を確かめる。ロジックの無い委譲だけのメソッドには個別のテストを書かない。
- 並行して呼ばれるもの(`session.Manager`)は `go test -race` で確かめる。

### 画面(`frontend/`)

- Vitest(jsdom)+ Testing Library(`@testing-library/react` / `@testing-library/user-event`)。テストはファイルの隣に `*.test.ts(x)` で置く。
- 画面は `AppContextProvider` に偽の `Api`(`testing/fakeApi.ts`)と偽の `ConnectAgentEvents` を渡して描き、利用者の操作(クリック・入力・キー)と表示で確かめる。実装の内部(state・hook の呼び出し回数)を確かめない。
- 純粋な補助関数は関数単位で確かめる。

### push の前に流す

- Go: `mise run test`(並行処理を触ったときは `go test -race ./...` も)/ `mise run lint`
- 画面: `mise run web-lint` / `mise run web-test` / `cd frontend && npm run build`(型検査は `tsc` で行われる)
- `internal/desktop` の公開メソッドや型を変えたら `mise run gen` を流し、生成物の差分もコミットする。

## Why

- 意味のないテストは保守の手間だけを増やし、実装を変えるたびに機械的な追従を強いる。
- 言語が保証する部分のテストは二重の検証にしかならない。
- 「壊れて困るか」で絞ると、テストが規則の仕様書として読める。
- app をフェイクで確かめると速く回せる。git と Claude CLI の振る舞いはフェイクでは分からないので、本物の git と、本物の claude の録画で確かめる。録画を分けるのは、本物の claude を動かすと時間とお金がかかり、ログインも要るため。

## How to apply

✅ `if err := tk.RequireClosable(d); !errors.Is(err, domain.ErrConflict) { t.Fatalf(...) }`
❌ `branch.NewName("fix-login")` の結果の `String()` が `"fix-login"` であることだけを確かめる / テストで `os.UserHomeDir()` の下に書く / 普段のテストから本物の `claude` を起動する。

## 関連

- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md)
- rule: [go-domain](go-domain.md) / [error-handling](error-handling.md) / [web-architecture](web-architecture.md) / [web-ui](web-ui.md)
