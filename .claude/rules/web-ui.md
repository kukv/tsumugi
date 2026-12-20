---
paths:
  - "frontend/src/ui/**"
  - "frontend/src/theme/**"
  - "frontend/**/*.stories.tsx"
---

# Web UI

部品層 `frontend/src/ui/`、画面の骨組み、デザイントークン、Storybook の規約。見た目は設計書 6.7 節とモックに従う。

## Rule

### 部品層

- 部品は `frontend/src/ui/` の自前層に置く。土台は Radix UI(`Dialog` / `RadioGroup`)+ Tailwind CSS v4 + `lucide-react`。MUI は使わない。
- Radix は `ui/` の中でだけ import する。画面が必要とする振る舞いが無ければ、画面で Radix を使わず `ui/` に部品を足す。
- 部品は見た目と操作だけを持つ。`useApp` や TanStack Query などのデータ取得に依存させず、値とコールバックを props で受ける。
- クラス名の結合は `cx`(`ui/cx.ts`)を使う。

### 画面の骨組み

- 左にメニュー列とツリー、中央に会話を置く(`docs/design.md` 6.7 節)。
  - メニュー列(幅 56px): 上にワークスペース、下に設定の歯車。
  - ツリー(幅 270px): ワークスペース → タスク → エージェント。状態の点と文言を付け、下に「＋ 新しいタスク」と「＋ ワークスペース」。
  - 会話: 上部にタスク名と相手、操作のボタン。その下に時系列、いちばん下に入力欄。
- 右の成果欄は後の段で足す。

### デザイントークン

- 色・角丸・フォントのトークンは `frontend/src/theme/index.css` の `@theme` に定義し、`bg-surface` / `text-ink` のようにトークン名のクラスで使う。部品や画面に色コード(`#b8f5d0` 等)を直書きしない。
- トークンを足す・変えるときは `index.css` だけを書き換え、`theme/Tokens.stories.tsx` で一覧を確かめる。
- フォントはネットワークから読み込まない(OS のフォントを使う)。

### Storybook

- 部品と画面はファイルの隣に `*.stories.tsx` を置き、見た目の確認とレビューに使う。`title` は `ui/<部品名>` / `features/<画面名>`。
- 部品の Story は状態を並べる(種類 × 通常 / 無効 / 読み込み中 等)。
- 画面の Story は `testing/StoryProviders.tsx` で偽の `Api` を `AppContextProvider` に渡して描き、少なくとも「通常」「空」「読み込み失敗」を置く。読み込み中・失敗は `testing/fakeApi.ts` でメソッドごとに差し替え、サンプルデータは `testing/samples.ts` を使う。MSW は入れない。
- `@storybook/addon-a11y` の検査結果を見て、違反を残さない。
- CI は `npm run build-storybook` を流すので、Story が壊れたまま push しない。

## Why

- 部品を 1 層に集めると、見た目の変更が部品とトークンの書き換えで済み、画面ごとの見た目のぶれが無くなる。
- 色をトークン経由にすると、配色の変更が `index.css` の 1 か所で終わる。
- Story があれば、ユーザが画面を目で見てレビューでき、状態ごとの崩れにも気づける。

## How to apply

✅ `<Button variant="primary" loading={pending}>` / `className={cx("rounded-card bg-surface", active && "bg-surface-2")}`
❌ 画面で `@radix-ui/react-dialog` を直接 import する / `style={{ color: "#b8f5d0" }}` / 部品の中で `useQuery` を呼ぶ。

## 関連

- 設計書: [docs/design.md](../../docs/design.md) 6.7 節
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 15・Task 16
- rule: [web-architecture](web-architecture.md) / [testing](testing.md)
