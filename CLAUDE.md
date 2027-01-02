# tsumugi

複数リポのタスクを、リポごとの Claude Code か Codex のエージェントで進める macOS と Windows のデスクトップアプリ。Electrobun（Bun）と、Claude Agent SDK と `codex app-server` でエージェントを動かすバックエンド(`backend/`)と React の画面(`frontend/`)を、Electrobun の RPC(契約は `backend/src/rpc/`)でつなぐ。ビルドした本物のアプリを動かす E2E は `e2e/` に置く。

## コミュニケーション言語

**ユーザとのやり取りは全て日本語で行う。** 応答・説明・質問・PR/commit メッセージ・コードコメントを含め、ユーザ向けの文章は日本語で書く(英語で返さない)。

## 参照先

- `docs/design.md` — 設計書
- `docs/superpowers/plans/` — 実装計画

## コマンド

`mise run <name>` で流す(定義は `mise.toml`)。

| name | 内容 |
|---|---|
| `dev` | アプリを開発モードで起動する(先に画面を Electrobun 向けにビルドする)。データは、ふだん使うアプリと別の `dev.kukv.tsumugi.dev` に置く |
| `build` | アプリをビルドする(出力先は `backend/build/`)。配る dmg と zip は、タグの push で `.github/workflows/release.yml` が作る |
| `test` | バックエンドのテスト(`backend/` で `hutch test`) |
| `typecheck` | バックエンドの型検査 |
| `lint` | バックエンドの Oxlint(型を使うルールを含む) |
| `format` | バックエンドの整形。Oxfmt で書き換える。CI は `oxfmt --check` で確かめる |
| `web-test` | 画面のテスト(`frontend/` で `bun run test`) |
| `web-lint` | 画面の Oxlint(`frontend/` で `bun run lint`) |
| `web-format` | 画面の整形。Oxfmt で書き換える(`frontend/` で `bun run format`)。CI は `format:check` で確かめる |
| `e2e` | ビルドした本物のアプリを動かす E2E(`e2e/`)。先にアプリをビルドする。macOS では、ターミナルにアクセシビリティ(macOS 27 からは「デバイスの制御とデータへのアクセス」)の許可が要る |
| `release` | 次の版(`yyyy.MM.dd.NNN`)のタグを `origin/main` に打って push する。確認のあと、リリースが始まる |
| `storybook` | Storybook を起動する |

## PR

- 種類と例外は、本文でなくラベルで付ける。CI の `merge-ready` が読む。付け忘れると不合格になり、付けると自動で流れ直す。例: `gh pr create --label "Kind: Feature"`、`gh pr edit <番号> --add-label "Decision: Not needed"`。
- 本文は `.github/pull_request_template.md` の見出しに合わせる。付けるラベルの一覧もそこにある。意味は `docs/autonomous-dev.md` の「ラベル」。

## rules の書き方

- `.claude/rules/*.md` は、先頭の `paths:` のあとに `## Rule`(`###` の小見出しごとに短い箇条)、`## Why`、`## How to apply`、`## 関連` の順で書く。
- 書くのは原則だけ。メソッドに固有の例外や振る舞い、手順はそのメソッドのコメントに書く。コードを見れば分かること(ファイルやメソッドの一覧、配線の細部、定数の値)と移行の記録は書かない。
- 決まりは 1 つのファイルにだけ置き、ほかのファイルからは 1 行で指す。関連は決まりのファイルと `docs/design.md` だけを指す。

## 絶対に守る原則

詳細は `.claude/rules/*.md` に置かれ、Claude Code では編集対象に応じて自動ロードされる(Codex は `AGENTS.md` の手順で読む)。ここでは絶対に外せない 4 原則だけ:

1. **層責務と依存方向**: main → app ← infra / domain は横断・逆方向の依存禁止
2. **不在は型で表す**: 無いことが普通にある値は `T | undefined` で返す。無ければ困る検索は `NotFoundError` を投げる。`null` は JSON と React の境界でだけ使う
3. **リッチドメイン**: ビジネスロジックは domain に。app のサービスは薄い orchestration。集約は object graph(子を ID で持たない)
4. **`backend/src/rpc/`(`schema.ts` と `views.ts`)が正本**: 画面は `import type` で直接読む。生成の手順は無い
