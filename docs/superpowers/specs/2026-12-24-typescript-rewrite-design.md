# バックエンドを TypeScript と Claude Agent SDK に移す

2026-12-24。`docs/design.md` の 5.2・5.3・6.1・6.4〜6.6・6.10 節を、この文書の内容で置き換える。ここに書いていない振る舞い（タスクのライフサイクル、ディスク上の配置、画面、成果欄、再起動、`ws_*` の決まりなど）は `docs/design.md` のままとする。

## 1. 何を、なぜ

Go のバックエンドを TypeScript に書き直し、Claude Code の操作を自前の実装から **Claude Agent SDK**（`@anthropic-ai/claude-agent-sdk`）に任せる。外枠は Wails から **Electrobun** に替える。

利用者の狙いは拡張性。stream-json の読み書き、別プロセスのフック、MCP サーバーとソケットを自前で持ち続けるより、SDK に任せたほうが、これから機能を足しやすい。言語を TS にそろえるのは、SDK の公式な実装が TS にあり、画面（React）とも言語がそろうため。

## 2. ゴール・ノンゴール・アンチゴール

**ゴール**
- 今の Go 版と同じ機能が、TS 版で macOS と Windows の両方で使える（「ターミナルで開く」を除く。3 節）。
- Claude Code の起動、入出力、許可確認、ガード、`ws_*` のツールは SDK の仕組みで実現し、自前のプロトコルの読み書き、別プロセスのフック、ソケットを持たない。
- **Codex のアダプターを足せる構造を保つ**。利用者の言葉では「2 週間後に Codex もやってと言ったらできるぐらい」。Claude に固有のもの（SDK の型、フック、プラグイン）は Claude のアダプターの中に閉じ込める（5.3 節）。
- 移している途中も、今の Go 版を使い続けられる（4 節の案 A）。

**ノンゴール**
- 新しい機能を足すこと。移し終えてから足す。
- Go 版の記録（タスク、ワークスペース、時系列）を引き継ぐこと。利用者の判断で捨てる。保存の形式は TS 版で作り直す。
- Windows の通知のクリックと、タスクバーのバッジ。Electrobun が対応していないため、無くてよい（利用者の判断。通知は「あれば嬉しい」程度）。
- 出した通知を消すこと。Electrobun に API が無い。
- 窓の半透明の地（すりガラス）と、全画面で macOS の帯が出たときに画面を下げる処理（`window:covered`）。利用者の判断で落とす。窓は普通の地の色にし、`internal/infra/macwindow` の Objective-C は移さない。タイトルバーを隠すことと信号ボタンの位置合わせは、Electrobun の `titleBarStyle` と `trafficLightOffset` で今に近づける。
- 自動更新、インストーラ、コード署名（今と同じ）。

**アンチゴール**（`docs/design.md` の 2 節を引き継ぐ）
- Claude Code のグローバル設定（`~/.claude/`）に書き込むこと。
- リポの中に、アプリ用のファイルを書き込むこと。
- 利用者の知らないところでブランチを消すこと。リポの本体の checkout を編集すること。
- 利用者の普段の権限設定（auto モードなど）をアプリが変えること。
- **利用者の dotfiles を書き換えること**（`~/.zshrc` など）。Hutch の導入でこれが起きた（6 節）。

## 3. 消す機能: ターミナルで開く

利用者の判断で、機能ごと消す（使う場面がほぼ無い）。これに伴って次のものが要らなくなる。
- 「ターミナルで開く」「アプリに戻す」の操作、「ターミナルで操作中」の状態、その間メッセージを溜めておく処理（`ErrInTerminal`、`ErrQueuedInTerminal`）。
- 設定のターミナルのコマンド（`SaveSettings` と、設定のダイアログのその欄）。
- 起動用のスクリプト（zsh、PowerShell）を書く処理。

`ws_msg` で溜めておくのは、もともと「ターミナルで操作中の宛先」だけだった。この機能を消したので、宛先が止まっていれば `--resume` 相当で起動し直して届け、溜めることはしない。ただし、届いていないメッセージをディスクに保存し、再起動しても失わない決まり（`docs/design.md` 6.9 節）は残す。

## 4. 進め方（決定: 案 A）

| 案 | 中身 | 結論 |
|---|---|---|
| **A. 並べて作り、最後に切り替える** | TS 版を同じリポの `backend/` で育て、小さな PR で順に main に入れる。Go 版は切り替えまで動く。全部揃ったら Go を消す | **採用**（利用者の判断）。レビューが小さく、途中も今のアプリを使える |
| B. 1 本のブランチで丸ごと置き換える | Go を消し、TS 版を作り切ってから main に入れる | 不採用。差分が巨大になり、最後まで main に入らない |

外枠の比較（`docs/design.md` の 5.3 節を置き換える）:

| 案 | 結論 |
|---|---|
| **Electrobun（Bun と OS の WebView）** | **採用**（利用者の判断）。全部 TS で書け、軽さは Wails 並み。2.x は Hutch が要る（6 節） |
| Tauri と Node のサイドカー | 不採用。成熟しているが、Rust の設定とプロセスが 2 つになる |
| Electron | 不採用。常に開いておくアプリとしてはメモリが重い（前からの理由） |
| Wails を残し、Node をサイドカーで動かす | 不採用。Go が残り、「TS に統一する」にならない |

### 段階（PR の単位）

各段階は main に入れられる大きさに分け、段階ごとに何で確かめるかを決めておく。順番は前の段階に依存する。

| # | 中身 | 確かめ方 |
|---|---|---|
| 0 | Go 版と画面から「ターミナルで開く」を消す（3 節） | Go と画面のテストが通る。画面にボタンが無い |
| 1 | `backend/` の雛形。mise で Hutch を入れ、Electrobun で窓を開き、今の `frontend/` を偽の `Api` で描く。CI に macOS と Windows のビルドを足す | `mise run` のタスクで窓が開く。CI が両 OS で通る |
| 2 | domain を移す（5.2 節）。Go のテストを TS に訳して一緒に移す | 訳したテストが全部通る |
| 3 | infra を移す（git、gh、リポの探し方、ワークスペースのディレクトリ、ログインシェルの環境変数、保存、ログ） | 単体テスト。git と gh は今の Go 版と同じくテスト用のリポで確かめる |
| 4 | Claude のアダプター（5.3 節）。SDK、ガードのフック、`ws_*` のツール、スキルのプラグイン、起動前の確認 | 録った SDK のメッセージを使ったテスト。実機でエージェントを動かし、許可確認、ガードの拒否、`ws_spawn` が通る |
| 5 | app のサービスを移す（タスク、セッション、オーケストレーション、返事待ち、成果欄、設定、ワークスペース） | 訳したテストが通る |
| 6 | 画面との契約（5.4 節）。`frontend/` に Electrobun 用の `Api` とイベントを足し、通知と Dock のバッジ（macOS）をつなぐ | 画面のテストが通る。実機で、Go 版と同じ操作が一通りできる |
| 7 | 配布。macOS の .app と、Windows の配り方（6 節） | 別の機械（か、PATH に claude の無い環境）で起動できる |
| 8 | 切り替え（条件は下）。Go、Wails、`frontend/bindings/` を消す。CLAUDE.md、`.claude/rules/`、`docs/design.md`、README、mise のタスク、CI を TS 版に書き直す | `mise run test` などが TS 版だけで通る |

**Go 版を消してよい条件**（段階 8）: macOS の実機で、Go 版と同じ操作が一通りできること。Windows の実機での確認は後で行う（利用者の判断）。それまで Windows 版は「未確認」として README と `docs/design.md` に明記する。CI の `windows-latest` のテストとビルドは通しておく。

## 5. 設計

### 5.1 配置

```
backend/                  Electrobun のプロジェクト（バックエンドと外枠）
├── electrobun.config.ts
├── hutch.config.ts
├── package.json
└── src/
    ├── domain/           業務の規則（Go の internal/domain）
    ├── app/              ユースケース（Go の internal/app）
    ├── infra/            外の世界（Go の internal/infra。CLI のアダプターもここ）
    │   └── agent/claude/ Claude のアダプター（SDK を使うのはここだけ）
    ├── rpc/              画面との契約（型）
    └── main/             入口。窓、RPC の受け口、通知、Dock（Go の main.go と internal/desktop）
frontend/                 今の React の画面。そのまま使う
```

- 層の向きは今と同じ: 入口（`main/`）→ `app` ← `infra`。`domain` はどこからも使われ、どこにも依存しない。横の依存と逆向きの依存は禁止。
- `bun:ffi` など Bun と Electrobun に固有の API は、`main/` と `infra/` の中にとどめる。`domain` と `app` は普通の TS で書き、どの実行環境でも動くようにする。
- 名前を `backend/` にするのは、切り替えたあとも名前を変えずに済むため（**私の判断**）。

### 5.2 domain

Go の `internal/domain` の規則（ガード、Windows のパスの書き方、ブランチ名の検証、リポの識別と名前のぶつかり、タスク名、時系列の組み立て、エージェントの状態、成果の PR の選び方、設定）を、**Go のテストごと** TS に訳す。Git Bash のパスの書き方のような、苦労して見つけた細かい場合がテストに詰まっているため（**私の判断**）。

- リッチドメインは保つ: 規則は domain に置き、app は薄い組み立てにする。集約は object graph（子を ID で持たない）。
- 「nil かつエラー無し」を返さない決まりは、TS では「`undefined` や `null` で不在を返さない。単一値の検索で見つからなければ `NotFoundError` を投げる」と読み替える。公開 API で `undefined` を「不在」の意味で返したいときは、事前に利用者の承認を得る。
- 値オブジェクト（`fspath.Abs`、`agent.ID` など）は、ブランドを付けた型と、検証する生成関数で表す。細部はビルダーに任せる。

### 5.3 CLI のアダプターと Claude のアダプター

**CLI に依存しない境界**（`docs/design.md` 6.4 節の「アダプターの境界」を引き継ぐ）。app が知るのは次の操作だけで、SDK の型は出さない。

`起動(cwd, 役割の指示, model, 再開するセッション ID?, 縛り, ツール, ガード)` / `ユーザーメッセージを送る` / `中断` / `許可確認に返事する` / `イベントを読む（共通の型）` / `停止`

イベントの共通の型は、少なくとも「メッセージ」「作業（ツール呼び出しと結果）」「許可確認」「確認の取り下げ」「ターン終了」「エラー」「セッションの開始（ID、CLI の版）」を持つ。

**CLI に依存しない形で持つもの**（Codex を足すときにそのまま使う）
- **`ws_*` のツールの中身**: `ws_msg`・`ws_ls`・`ws_spawn`・`ws_branch` の処理（今の `orchestration.Service`）と、入力の型と説明文。アダプターには「名前、説明、入力の形、処理」の並びとして渡す。
- **ガードの判定**: 「この道具をこの入力で、この役割と worktree で使ってよいか」を返す domain の関数（今の `guard`）。アダプターは道具を実行する前にこれを呼ぶ。

**Claude のアダプター**（`infra/agent/claude/`）が、これらを SDK に結びつける。

| 今の Go 版 | TS 版 |
|---|---|
| `claude -p --input-format stream-json …` を起動し、行を読み書きする | SDK の `query()` を、入力を流し続ける形（`AsyncIterable` のプロンプト）で使う |
| `--permission-prompt-tool stdio` と `control_request` の処理 | `canUseTool` の関数。返事が来るまで Promise を待たせる。`signal` の中止は「確認の取り下げ」にする |
| `interrupt` の `control_request` | `query.interrupt()` |
| 同梱プラグインのフック（`tsumugi hook` を別プロセスで起動） | `hooks.PreToolUse` の関数で、ガードの判定を呼ぶ。拒否は `permissionDecision: "deny"` と理由で返す |
| 同梱プラグインの MCP サーバー（`tsumugi mcp`）と Unix ソケット | `createSdkMcpServer` でアプリの中に置く。ツール名の接頭辞が変わるので、オーケストレーターの許可リストの `mcp__plugin_tsumugi_ws__*` も合わせて変える |
| `--plugin-dir`（スキル、フック、MCP） | `plugins` オプション。プラグインに残るのはスキルだけ。状態の置き場所にコピーし、利用者が書き換えたら上書きしない決まりは残す |
| `--append-system-prompt`、`--model`、`--resume`、`--permission-mode`、`--allowedTools`、`--disallowedTools` | SDK の同じ名前のオプション |
| 環境変数 `WS_SOCKET`・`WS_TASK_ID`・`WS_AGENT_ID`・`WS_WORKTREE`・`WS_ROLE` | 要らない。ツールとフックはアプリの中で動き、呼び出し元のエージェントは閉包で分かる |

- **claude は利用者が入れているものを使う**。`pathToClaudeCodeExecutable` に、ログインシェルの PATH で見つけた claude を渡す（**私の判断**）。理由: SDK が同梱する claude 本体は、Electrobun のビルドに入らない（試作で確認。配布用のビルドでは「Native CLI binary not found」で止まる）。同梱すると、OS ごとにアプリが約 324MB 増える。
- **起動前の確認**: 今の確認のうち、「フックが worktree の外への Write を拒否するか」（`hookcheck`）と、最低の版 2.1.295（フックの `onFailure` のため）は要らなくなる。フックがアプリの中で動くため。代わりに、SDK が求める claude の最低の版を確かめる。版はビルダーが SDK の資料から決める。Windows の Git Bash の確認と、PowerShell の道具を止める決まりは残す（`env` と `disallowedTools` で渡す）。
- **設定の読み込み**: 利用者の普段の権限設定に従う決まり（`docs/design.md` 6.4 節）を守るため、SDK の `settingSources` は、普段の `claude -p` と同じ設定を読む値にする。SDK の既定の値がどうなっているかは、ビルダーが確かめる。
- **プロセスの停止**: アプリを終えたときと「止める」ときに、claude とその子（道具のコマンド）を残さない決まりは残す。SDK の `spawnClaudeCodeProcess` で起動を差し替えれば、今と同じく macOS はプロセスグループ、Windows は Job Object で止められるはず。手段はビルダーに任せる。
- **オーケストレーターの縛り**（`docs/design.md` 6.4 節の許可リストと拒否リスト）は、そのまま SDK のオプションで渡す。

**Codex を足すとき**（今はやらない。差し込み口だけ確かめておく）: `infra/agent/codex/` に同じ境界のアダプターを足す。`ws_*` のツールは、同じ処理を普通の MCP サーバー（stdio か HTTP）として見せる。ガードは Codex 側の仕組み（承認の設定や sandbox）に、同じ判定の関数を結びつける。app と domain は変えずに済むことを、段階 4 のレビューで確かめる。

### 5.4 画面との契約

- 契約の正本は `backend/src/rpc/` の TS の型にする（Electrobun の `RPCSchema`）。画面向けの型（`TaskView`、`AgentView`、`ItemView` など）もここに置き、`frontend/` が直接 import する。生成の手順（`mise run gen`）は無くなる。
- 画面向けの型の形は、今の Go 版の `internal/desktop/views.go` と同じに保つ。そうすれば `frontend/` の画面と hook はほとんど変わらない。派生値（エージェントの状態、時系列の項目、許可確認の状態）を domain で計算して返す決まりも残す。
- `frontend/` で Wails の API に触れているのは `api/client.ts`、`app/agentEvents.ts`、`app/windowFrame.ts`、`app/platform.ts` だけ。ここに Electrobun 用の実装を足し、`AppProviders` で差し替える。ほかに、窓をつかんで動かす場所を示す CSS 変数 `--wails-draggable`（`Shell.tsx`、`Sidebar.tsx`、`SetupScreen.tsx`、`ConversationHeader.tsx`、`AgentsPanel.tsx`、`ui/BarButton.tsx`、`ui/Popover.tsx`）と、`vite.config.ts` の Wails の Vite プラグインも差し替える。Electrobun では `app-region: drag` / `no-drag` で同じことをする。切り替えまでは、Go 版のビルドには Wails の実装を、TS 版のビルドには Electrobun の実装を入れる（ビルド時に選ぶ手段はビルダーに任せる）。
- イベント（`agent:event`、`agent:status`、`task:changed`、`attention:open`）は、Electrobun の RPC のメッセージ（bun から webview へ）で送る。中身は今と同じく ID と種類だけにする。
- エラーは今と同じく `{ code, message, … }` で画面に届ける（`ApiError`）。Electrobun の RPC が投げられた例外をどう運ぶかを確かめ、足りなければ結果の型で包む。手段はビルダーに任せる。
- 画面のビルドは今の Vite のままにし、出力を Electrobun の `views://` に置く。Electrobun に Vite 用の設定（`electrobun-vite`）がある。使うかどうかはビルダーに任せる。

### 5.5 通知と Dock

- 返事待ちの通知は `Utils.showNotification`、押されたときは `Utils.onNotificationClick`（macOS だけ）、Dock のバッジは `Dock.setBadge`（macOS だけ）で出す。
- Windows は通知を出すだけ。押しても会話へ飛ばない。バッジも出ない（ノンゴール）。
- 出した通知を消す API が無いので、答えたあとも通知センターに残る（今の Windows 版と同じ扱い）。件数のバッジは減らす。
- 試作では、署名していないアプリで通知の許可が「許可されていない」になり、通知が出なかった。段階 6 で、許可を求める流れと、許可が無いときの扱い（今と同じく、ログに残すだけで起動は止めない）を実機で確かめる。

### 5.6 状態の置き場所

- TS 版は、Go 版（`~/Library/Application Support/tsumugi`、Windows は `%APPDATA%\tsumugi`）とは**別の場所**に保存する。移している間に両方を動かしても、ぶつからないようにするため（**私の判断**）。場所は Electrobun のアプリの識別子にもとづく場所（`Utils.paths` など）を使い、切り替えたあとも変えない。
- 保存の形式は作り直してよい（利用者の判断）。JSON のファイルにするか SQLite（`bun:sqlite`）にするかは、ビルダーに任せる。時系列は全イベントを保存し、届いていないメッセージを再起動しても失わない決まり（`docs/design.md` 6.9 節）は守る。
- Unix ソケット（`ws.sock`）は要らなくなる。

## 6. ビルドと配布

- **Hutch**: Electrobun 2.x は、ビルドに Hutch（同じ開発元のビルドの道具）を使う。避けられない（利用者の判断で、一旦は Hutch で進める）。
  - Hutch は、リポの `mise.toml` に mise の `http` バックエンドで入れる。`~/.zshrc` は書き換えない。試作で確かめた形:
    ```toml
    [tools."http:hutch"]
    version = "0.31.0"
    bin_path = "bin"
    strip_components = 1

    [tools."http:hutch".platforms]
    macos-arm64 = { url = "https://hutch.blackboard.sh/hutch/builds/<revision>/macos-arm64/hutch.tar.gz", checksum = "sha256:…" }
    # windows-x64 などを足す。URL と checksum は https://hutch.blackboard.sh/hutch/releases/<version>/manifest.json にある
    ```
  - URL にはバージョン番号ではなくビルドの識別子が入る。Hutch を上げるときは、manifest から OS ごとの URL と checksum を書き写す。Renovate では上げられない。
  - `bunx electrobun …` を使わない。初回に Hutch を入れるとき `~/.zshrc` を書き換えるため（試作で起きた）。CI でも mise から入れる。
  - Hutch は Bun などの道具を `~/.hutch` に落とす。dotfiles の外なので構わない。
  - パッケージの管理は、Hutch の内蔵の解決役ではなく npm を使う（`hutch.config.ts` の `packageManager`）。`frontend/` と同じで、Renovate も使えるため（**私の判断**）。
- **mise のタスク**: 切り替えまでは、今のタスクを残し、TS 版のタスクを別の名前で足す（例: `ts:dev`、`ts:build`、`ts:test`、`ts:lint`）。切り替えたら、今の名前（`dev`、`build`、`test`、`lint`）を TS 版に付け替える。
- **テスト**: `backend/` は `bun test` で流す（実行環境と同じ Bun で確かめるため）。`frontend/` は今の Vitest のまま。CI は macOS と `windows-latest` の両方で流す。
- **macOS**: Electrobun が作る .app（初回の起動で自分を展開する形）と dmg。試作では 106MB（圧縮して 33MB）で、動いているときの Bun のプロセスは約 130MB（WebView のプロセスは別）。
- **Windows**: 今は Scoop で exe を配っている（`bucket/tsumugi.json`、`release.yml`）。Electrobun の Windows の出力（セットアップの zip）を Scoop で配れるかは確かめていない。段階 7 で確かめ、だめなら配り方を利用者と相談する。Windows でのビルドは、CI の `windows-latest` で行う。

## 7. 試作で確かめたこと（2026-12-24、macOS、Claude Code 2.1.357、SDK 0.3.357、Electrobun 2.0.8、Hutch 0.31.0、Bun 1.4.4）

使い捨ての試作で、次のことを確かめた。
- SDK の `query()` を入力を流し続ける形で使い、`canUseTool` の許可確認を画面に出して返事を返せた。
- `hooks.PreToolUse` の関数で、作業場所の外への Write を拒否できた。別プロセスのフックも MCP サーバーも要らない。
- 配布用のビルドを、PATH に claude の無い環境で起動すると、SDK が同梱の claude 本体を見つけられずに止まる。`pathToClaudeCodeExecutable` に利用者の claude を渡すと動いた。
- Hutch を mise の `http` バックエンドで入れ、`~/.hutch` を使わない空の状態からビルドできた。`~/.zshrc` は変わらなかった。
- 通知の許可が「許可されていない」になり、通知と Dock のバッジは見られなかった。通知のクリックとバッジは、Electrobun のソースで macOS だけと確かめた。
- Windows は試していない。実機での確認は後で行う（利用者の判断）。

## 8. 未決事項とビルダーに任せること

**利用者と相談して決めること**
- Windows の配り方。Scoop で配れなかった場合（段階 7）。
- Codex のアダプターの詳細（`docs/design.md` 9 節のまま）。

**ビルダーに任せること**
- 保存の形式（JSON か SQLite か）と、その中身の形。
- 画面のビルドで Wails と Electrobun の実装を選ぶ手段。
- RPC でエラーを運ぶ手段。
- プロセスを子ごと止める手段（`spawnClaudeCodeProcess` など）。
- SDK の `settingSources` の値と、claude の最低の版。
- 値オブジェクトの TS での表し方。
- `.claude/rules/` の TS 向けの書き直しの中身（段階 8。domain・app・infra の決まりは Go 版の内容を引き継ぐ）。
