---
paths:
  - "frontend/src/ui/**"
  - "frontend/src/theme/**"
  - "frontend/**/*.stories.tsx"
---

# Web UI

部品層 `frontend/src/ui/`、画面の骨組み、デザイントークン、Storybook の規約。見た目は `docs/design.md` 6.7 節と、画面の仕立て直しの設計書に従う。

## Rule

### 部品層

- 部品は `frontend/src/ui/` の自前層に置く。土台は Radix UI(`Dialog` / `RadioGroup` / `Popover`。`ui/Sheet` は Radix の `Dialog` を包んだもの)+ Tailwind CSS v4 + `lucide-react`。MUI は使わない。
- Radix は `ui/` の中でだけ import する。画面が必要とする振る舞いが無ければ、画面で Radix を使わず `ui/` に部品を足す。
- 部品は見た目と操作だけを持つ。`useApp` や TanStack Query などのデータ取得に依存させず、値とコールバックを props で受ける。
- クラス名の結合は `cx`(`ui/cx.ts`)を使う。

### 画面の骨組み

- 窓の地(`bg-glass`)の上に、サイドバー・会話のカード・右の欄を置く(`docs/design.md` 6.7 節)。サイドバーは地に直接置く。カードは `bg-surface`、角丸 12px(`rounded-pane`)、細い明るい縁と影(`shadow-pane`)。カードの間と窓の縁は 6px。`bg-glass` の色(`--color-glass`)は `theme/index.css` で透けのある `rgba` にしているが、窓そのものの外観と透け方は Electrobun の設定で決めていない(`backend/src/main/window.ts` に地の色・透明・外観の設定は無い)。画面の中の配色は CSS(`:root` の `color-scheme: dark`)で暗いほうに固定する。Windows の見え方は実機では未確認。
- 上端の段: ボタン(`ui/BarButton.tsx`)は欄の外に重ね、欄を開閉しても開閉のボタンを動かさない。左から「サイドバー」「返事待ち」(件数を付ける)「新しいタスク」、右端に「エージェントの欄」(タスクがあるときだけ)。全画面と Windows(標準のタイトルバーを残す)では信号ボタンが無いので左端に詰める。全画面で上に寄せて出る macOS の帯は上端に重なり、画面は下げない(帯が隠す高さは Electrobun から分からないため。`frontend/src/app/electrobunWindow.ts` は常に `covered: 0` を送る。`docs/design.md` 6.7 節)。
- 信号ボタンは上端のボタンの列と高さを揃える(TS 版は `backend/src/main/window.ts` の `trafficLightOffset`。Electrobun では OS の既定の位置に足す量で、実機で合わせた)。つかんで窓を動かせるのは、上端の段の、ボタン以外の場所で、`ui/drag.ts` の `drag` / `noDrag`(`--electrobun-app-region` を持つ)で指定する。
- サイドバー(幅 260px): 上端の段、ワークスペース名(押すとメニュー)、見出し「タスク」、タスクの一覧、設定。行は状態の印、名前、状態の文言。オーケストレーターのいるタスクは指揮の印にし、返事待ちがあれば件数を出す。指揮の状態は読み上げの名前にも入れる。そのタスクを選んでいるときだけ、下にエージェントを字下げして並べる(オーケストレーターは並べない)。行に触れるかフォーカスを置くと、右端の文言が「…」(タスクのメニュー)に替わる。タスクが無ければ「まだありません」だけを出し、作るボタンは置かない。
- サイドバーを閉じると、ワークスペースのアイコンが上端のボタンの列に並ぶ。
- 会話のカード: 見出しの帯(高さ 44px)に、タスク名、「相手 ⇄ エージェント」、右にタスクのメニュー。下に起動時の警告の帯、時系列、入力欄。時系列と入力欄は幅 780px までの中央の列に収める。
- 右の欄(幅 290px): 題名は「エージェント」と人数(オーケストレーターは数えない)。最初はオーケストレーターのいるタスクで開き、ソロで閉じる。一度開閉したら、アプリを閉じるまでその選択に従う。
- 右の欄の「成果」(`Outcomes.tsx`): 枚の並びの下、同じスクロールの中に、エージェントごとの差分・未コミットの数・PR・CI を 1 体 1 行で出す。枚と同じ地と角丸にし、並びはツリーの順のまま変えない(押すボタンが動かないように)。オーケストレーターと、まだブランチの無いエージェントの行は無く、出す行が 1 つも無ければ見出しも出さない。読み込み中は何も足さず、失敗は前の値を残して理由を添える。「PR を作る」は、PR が無いと分かり、進んだコミットがあるときだけ出す。失敗の理由は、改行を残してその行に出し、次に押すか、成功するか、行に PR が出るまで残す。
- 状態の印(`ui/StatusGlyph.tsx`)は色と形で分ける。作業中は回る輪(「動きを減らす」では回さない)、返事待ちは光る点、待機中は白抜きの丸、停止中は線の入った丸。
- 操作の置き場所: 欄の開閉は上端の左右の端。新しいタスクを作るボタンは画面に 1 つだけ。名前を変える、閉じるなどたまに使う操作はメニュー(`ui/Popover.tsx`)に入れる。上端のボタンは同じ形(28px、枠なし、触れると地が付き、名前とショートカットが出る)。
- 塗りつぶしの青は、送信、許可、ダイアログの決定、空の画面の主ボタンにだけ使う。
- ショートカット(⌘ は macOS。Windows では Ctrl に置き換え、表示も `app/platform.ts` の `keyLabel` で `Ctrl+…` にする): ⌘⇧S でサイドバーの開閉、⌘O でワークスペースのメニュー、⌘1〜⌘5 で並び順のワークスペースへ。ダイアログ、シート、メニューを開いているあいだは効かせない。ワークスペースのメニューだけは、⌘1〜⌘5(移って閉じる)と ⌘O(閉じる)を受ける。日本語の変換中は効かせない。
- ワークスペースを閉じる操作は、窓の上端から下りるシート(`ui/Sheet.tsx`)で出す。ダイアログと同じく Radix は `ui/` の中に置く。
- 画面の文言は「リポジトリ」と書き、末尾に「…」を付けない(長い文を切ったときの「…」と、メニューを開くボタンの「…」は残す)。

### デザイントークン

- 配色は暗い 1 種類だけで、地と面は無彩色の濃淡。色を使うのは、状態、ワークスペースのアイコン、送り手、主ボタン、危険だけ。
- 強調色は `accent`(`#0071e3`。白い字を載せる塗り)で、地の上に青い字を置くときは `accent-ink` を使う。字と地のコントラストは 4.5:1 以上にする。状態は色だけで伝えない。ワークスペースのアイコンの色は `ws-0`〜`ws-5`(名前から決めた色を基本にし、前の行と重なれば次の空いた色。6 個までは重ならない)。
- `idle` は、`surface-3` と `bubble` の上の文字には使わない(4.5:1 に届かない)。
- 選んでいる行(`selected`)と触れている行(`hover`)の上の副文字は `ink` にする(`ink-sub` では 4.5:1 を割るか、余裕が無い)。
- 色・角丸・フォントのトークンは `frontend/src/theme/index.css` の `@theme` に定義し、`bg-surface` / `text-ink` のようにトークン名のクラスで使う。部品や画面に色コード(`#b8f5d0` 等)や `white/10` を直書きしない。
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

- 設計書: [docs/design.md](../../docs/design.md) 6.7 節 / [画面の仕立て直し](../../docs/superpowers/specs/2026-12-22-ui-polish-design.md)
- 実装計画: [docs/superpowers/plans/2026-12-20-solo-mvp.md](../../docs/superpowers/plans/2026-12-20-solo-mvp.md) Task 15・Task 16 / [docs/superpowers/plans/2026-12-22-ui-polish.md](../../docs/superpowers/plans/2026-12-22-ui-polish.md)
- rule: [web-architecture](web-architecture.md) / [testing](testing.md)
