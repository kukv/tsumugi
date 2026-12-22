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

- 部品は `frontend/src/ui/` の自前層に置く。土台は Radix UI(`Dialog` / `RadioGroup`。`ui/Sheet` は Radix の `Dialog` を包んだもの)+ Tailwind CSS v4 + `lucide-react`。MUI は使わない。
- Radix は `ui/` の中でだけ import する。画面が必要とする振る舞いが無ければ、画面で Radix を使わず `ui/` に部品を足す。
- 部品は見た目と操作だけを持つ。`useApp` や TanStack Query などのデータ取得に依存させず、値とコールバックを props で受ける。
- クラス名の結合は `cx`(`ui/cx.ts`)を使う。

### 画面の骨組み

- 窓の地の上に、サイドバー・会話のカード・「いま」のカードを置く(`docs/design.md` 6.7 節)。カードは角丸 10px(`rounded-pane`)、カード間と窓の縁は 8px。地は `bg-ground`、カードは `bg-surface`。
  - サイドバー(幅 250px、地に直接置く): 上に信号ボタンの場所(高さ 38px、窓をつかめる)、選んでいるワークスペースの名前と「閉じる…」、そのワークスペースのタスクだけの一覧(ソロの行は状態の点と「ソロ・<状態>」。オーケストレーターのいるタスクの行は先頭に ◎ を置いて指揮の状態で色を変え、返事待ちの件数か、無ければ「指揮 <状態>」を出す。指揮の状態は読み上げの名前にも入れる。色だけで状態を伝えない)、「＋ 新しいタスク」。いちばん下の帯にワークスペースのアイコン(最大 5 個、返事待ちのあるものは必ず並べ、6 個以上で「…」)、「＋」、設定。オーケストレーターのいるタスクは、選んでいるときだけエージェントを字下げして並べ(状態の点と文言)、オーケストレーターは並べない。選んだタスクの行は `bg-selected` の明るい塊で囲み、塊の中で選んでいる行は `bg-ink/5` を重ねる(副文字との比 4.5:1 を保つため、それより濃くしない)。
  - 会話のカード: 上に見出しの帯(高さ 46px)。左にサイドバーの開閉のボタン(ラベルは「サイドバー」、`aria-pressed`)とタスク名と相手、右に操作のボタン。その下に起動時の警告の帯、時系列、いちばん下に入力欄。帯の高さは `main.go` の `InvisibleTitleBarHeight` と揃える。帯はつかんで窓を動かせ、中のボタンは外す(`--wails-draggable`)。サイドバーを隠すと、左の信号ボタンの場所(左 76px)を空ける。
  - 「いま」のカード(幅 290px): タスクを選んでいるときだけ出す。エージェントの状態、返事待ちの許可・質問、成果と PR の場所(中身は後の段で足す)。
- ショートカット: ⌘⇧S でサイドバーの開閉、⌘O でワークスペースの切り替えの一覧、⌘1〜⌘5 で並んでいるアイコンへ。ダイアログやシートを開いている間は効かせない。
- ワークスペースを閉じる操作は、窓の上端から下りるシート(`ui/Sheet.tsx`)で出す。ダイアログと同じく Radix は `ui/` の中に置く。

### デザイントークン

- 配色は暗い 1 種類だけ。強調色は `accent`(`#0071e3`。白い字を載せる塗り)で、地の上に青い字を置くときは `accent-ink` を使う。字と地のコントラストは 4.5:1 以上にする。ワークスペースのアイコンの色は `ws-0`〜`ws-5`(名前から決めた固定の 6 色)。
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

- 設計書: [docs/design.md](../../docs/design.md) 6.7 節 / [画面の作り直し](../../docs/superpowers/specs/2026-12-22-ui-redesign-design.md)
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 15・Task 16 / [docs/superpowers/plans/2026-12-22-ui-redesign.md](../../docs/superpowers/plans/2026-12-22-ui-redesign.md)
- rule: [web-architecture](web-architecture.md) / [testing](testing.md)
