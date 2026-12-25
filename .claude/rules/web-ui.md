---
paths:
  - "frontend/src/ui/**"
  - "frontend/src/theme/**"
  - "frontend/**/*.stories.tsx"
---

# Web UI

## Rule

### 部品層

- 部品は `ui/` の自前の層に置く。土台は Radix UI + Tailwind CSS v4 + `lucide-react`。MUI は使わない。
- Radix は `ui/` の中でだけ読む。
- 部品はデータを取らない。値とコールバックを props で受ける。
- クラス名は `cx`(`ui/cx.ts`)でつなぐ。

### 画面の配置と操作

- 配置と見た目は [docs/design.md](../../docs/design.md) 6.7 節に従う。ここに写さない。
- 塗りの青いボタンは主な操作だけ。「新しいタスク」のボタンは画面に 1 つ。たまに使う操作はメニューに入れる。
- ショートカットの ⌘ は、Windows では Ctrl にし、表示は `keyLabel` で作る。ダイアログ・シート・メニューが開いているあいだと、日本語の変換中は効かせない(ワークスペースのメニューの例外は [docs/design.md](../../docs/design.md) 6.7 節)。
- 文言は「リポジトリ」と書く。文言の末尾に「…」を付けない(切り詰めとメニューのボタンを除く)。

### トークン

- 色・角丸・フォントのトークンは `theme/index.css` の `@theme` だけに置き、トークン名のクラスで使う。色を直に書かない。
- 字と地のコントラストは 4.5:1 以上。状態を色だけで伝えない。
- `idle` の字を `surface-3` と `bubble` の上に置かない。選んだ行と触れた行の補足の字は `ink`。
- フォントはネットワークから読まない。

### Storybook

- 部品と画面の隣に `*.stories.tsx` を置く。
- 画面は少なくとも「通常」「空」「読み込み失敗」。偽物は `testing/` から使い、MSW は使わない。
- a11y の addon で違反を残さない。CI が Storybook をビルドするので、壊したまま push しない。

## Why

- 部品を 1 層に集めれば、見た目の変更が部品とトークンで済み、画面ごとにぶれない。
- 色をトークンにすれば、配色の変更が `index.css` の 1 か所で終わる。
- Story があれば、利用者が状態ごとの画面を目で見てレビューできる。

## How to apply

- [ ] 画面で `@radix-ui/*` を読んでいないか。部品の中で `useQuery` を呼んでいないか
- [ ] `#b8f5d0` や `white/10` を直に書いていないか
- [ ] 新しい部品と画面に Story を置いたか

## 関連

- [web-architecture](web-architecture.md) / [testing](testing.md)
- [docs/design.md](../../docs/design.md) 6.7 節
