# tsumugi

複数リポのタスクを、リポごとの Claude Code のエージェントで進める macOS と Windows のデスクトップアプリ。Wails v3（Go）と React の画面を、Wails のサービスとバインディングでつなぐ。

## コミュニケーション言語

**ユーザとのやり取りは全て日本語で行う。** 応答・説明・質問・PR/commit メッセージ・コードコメントを含め、ユーザ向けの文章は日本語で書く(英語で返さない)。

## 参照先

- `docs/design.md` — 設計書
- `docs/superpowers/plans/` — 実装計画

## コマンド

`mise run <name>` で流す(定義は `mise.toml`)。

| name | 内容 |
|---|---|
| `dev` | アプリを開発モードで起動する(`wails3 dev`) |
| `build` | アプリをビルドする(`wails3 build`。出力先は `bin/`) |
| `package` | macOS の .app を作る(`wails3 package`)。Windows の exe は、タグの push で `.github/workflows/release.yml` が作る |
| `gen` | `internal/desktop` から `frontend/bindings/` を再生成する |
| `test` | Go のテスト(`go test ./...`) |
| `lint` | `golangci-lint run` |
| `web-test` | 画面のテスト(`frontend/` で `npm test`) |
| `web-lint` | 画面の ESLint(`frontend/` で `npm run lint`) |
| `storybook` | Storybook を起動する |
| `ts:dev` | TS 版を開発モードで起動する(先に画面を Electrobun 向けにビルドする) |
| `ts:build` | TS 版をビルドする(出力先は `backend/build/`) |
| `ts:test` | TS 版のバックエンドのテスト(`hutch test`) |
| `ts:typecheck` | TS 版のバックエンドの型検査 |

## 絶対に守る原則

詳細は `.claude/rules/*.md` に置かれ、編集対象に応じて自動ロードされる。ここでは絶対に外せない 4 原則だけ:

1. **層責務と依存方向**: desktop → app ← infra / domain は横断・逆方向の依存禁止
2. **「nil かつエラー無し」を返さない**: 単一値の検索で見つからないときは `domain.ErrNotFound` で表現する。公開 API で nil を「不在」の意味で返したい場合は、事前にユーザ承認を得る
3. **リッチドメイン**: ビジネスロジックは domain に。app のサービスは薄い orchestration。集約は object graph(子を ID で持たない)
4. **`internal/desktop` の公開メソッドとその型が正本**: 変えたら `mise run gen` でバインディングを作り直してコミットする。`frontend/bindings/` を手で直さない
