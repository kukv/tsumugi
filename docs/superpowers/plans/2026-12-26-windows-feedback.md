# Windows の動作確認のフィードバック 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Windows の実機での動作確認で見つかった 3 つの問題を直す。窓にボタンが無いこと、Scoop の Git で Git Bash が見つからないこと、入力欄の送り方。

**Architecture:** 3 つは互いに独立していて、タスクごとに別のブランチと PR にする。窓のタイトルバーは、OS の判定を infra の `config` に置き、`main/window.ts` が受け取って切り替える。Git Bash の探し方は変えない(利用者の判断)。かわりに、見つからないときのエラー文と文書に、Scoop の Git を使うときの設定を書く。入力欄は、macOS と Windows のどちらでも Enter で送り、Shift+Enter で改行する。

**Tech Stack:** TypeScript、Electrobun 2.0.8(`titleBarStyle: "hidden" | "hiddenInset" | "default"`)、bun:test、React、Vitest、Testing Library

**Spec:** 無し。利用者の依頼のタスク(TSUMUGI-1〜3、2026-12-25)と、2026-12-26 の利用者の判断がもとになる。

## 利用者の判断(2026-12-26)

- TSUMUGI-1: Git Bash の探し方は、Claude Code と同じ順のまま変えない。Scoop の shim はたどらない。
- TSUMUGI-3: ⌘Enter と Ctrl+Enter では送らない。送るのは Enter だけにする。`/` の候補が出ているあいだの Shift+Enter は改行にする。
- 1 つの計画で進め、PR はタスクごとに分ける。

## Global Constraints

- 層の決まり(`.claude/rules/backend-architecture.md`)を守る。`process.platform` で分けてよいのは infra の中だけ。
- 振る舞いを変えるところには、その振る舞いを確かめるテストを書く(`.claude/rules/testing.md`)。
- 変えた振る舞いに合わせて、`docs/design.md` の該当の箇所を直す。7 節(Windows の実機で確かめること)は、今回の結果を反映する。
- サブエージェントは、アプリを起動しない。本物の `claude` を起動しない。dotfiles、`~/.claude/`、アプリのデータの置き場所を読み書きしない。
- ほかのリポジトリの名前を、コード・コメント・コミット・PR に書かない。
- 日本語で書く。コミットの末尾には `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` を付ける。
- 各タスクの終わりに、`mise run test`・`mise run typecheck`・`mise run web-test`・`mise run web-lint`・`cd frontend && npx tsc -b` を流す。流すのは、そのタスクが触った側の分だけでよい。`npx tsc -b` が作る `frontend/tsconfig.tsbuildinfo` はコミットせずに消す。

## Review Focus

1. Windows で `titleBarStyle: "default"` にしたとき、画面の上端の段が OS のタイトルバーと重ならない。`Shell.tsx` は Windows では左を詰める(`lead` が 14)。
2. macOS の信号ボタンの位置が変わらない(`trafficLightOffset { x: 11, y: 11 }`)。
3. 日本語の変換を確定する Enter で送らない。Enter で送るようになったので、誤って送ったときの影響が前より大きい。`isComposing` と `keyCode === 229` の確かめを残す。
4. `/` の候補が出ているあいだ、Enter は候補を選び、送らない。Shift+Enter は改行し、候補も選ばない。
5. 空の欄と送信中の Enter で、空の文を送ったり 2 回送ったりしない。今の `submit()` の確かめに従う。

---

### Task 1: Windows では標準のタイトルバーを出す(TSUMUGI-2)

ブランチは `fix/windows-title-bar`。この計画のファイルも、このブランチでコミットする。

**Files:**
- Modify: `backend/src/infra/config/config.ts`(`isWindows()` を足す)
- Modify: `backend/src/main/window.ts`、`backend/src/main/window.test.ts`、`backend/src/main/index.ts`
- Modify: `docs/design.md`(6.7 節の Windows の項と 7 節)

**Interfaces:**
- Produces:
  - `config.isWindows(): boolean`: `process.platform === "win32"` かどうか。
  - `mainWindowOptions(windows: boolean)`: 戻り値の型の `titleBarStyle` を `"hiddenInset" | "default"` にする。

- [ ] **Step 1:** テストを書く(`window.test.ts`)
  - `mainWindowOptions(true).titleBarStyle` が `"default"` になる。
  - `mainWindowOptions(false).titleBarStyle` が `"hiddenInset"` になり、`trafficLightOffset` が `{ x: 11, y: 11 }` になる。
  - 今の 2 つのテストは `mainWindowOptions(false)` を使う形に直す。
- [ ] **Step 2:** テストが失敗することを確かめる。`cd backend && hutch test src/main/window.test.ts`
- [ ] **Step 3:** 実装する
  - `config.isWindows()` を足す。
  - `mainWindowOptions(windows)` は、`windows` なら `"default"`、そうでなければ `"hiddenInset"` を返す。
  - `index.ts` は `mainWindowOptions(config.isWindows())` を使う。
  - コメントには、Windows はタイトルバーを隠すとボタンごと消えるので標準のタイトルバーを残す、と書く。
- [ ] **Step 4:** テストが通ることを確かめる。`mise run test && mise run typecheck`
- [ ] **Step 5:** `docs/design.md` を直す
  - 6.7 節の Windows の項に、窓の設定は `titleBarStyle: "default"` であることを足す。
  - 7 節に、「Windows ではタイトルバーを隠すと閉じるボタンなどが消えた。標準のタイトルバーにした」という実機の結果を足す。
- [ ] **Step 6:** Commit `fix: Windows では標準のタイトルバーを出す`

### Task 2: Git Bash が見つからないときに、Scoop の Git での設定の仕方を伝える(TSUMUGI-1)

ブランチは `fix/git-bash-scoop-hint`。`origin/main` から切る。

**Files:**
- Modify: `backend/src/infra/agent/claude/adapter.ts`(`errNoGitBash`)、`backend/src/infra/agent/claude/adapter.test.ts:143`
- Modify: `docs/design.md`(6.3 節の Windows の項、193 行のあたりと、7 節の 8)、`README.md`(Windows の要件)

- [ ] **Step 1:** テストの期待する文(`adapter.test.ts:143`)を、新しい文に直す。新しい文は次のとおり。
  `Git Bash が見つからないため、エージェントを起動しません。Git for Windows を入れるか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe の場所を設定して、tsumugi を起動し直してください。Scoop で入れた Git なら、場所は %USERPROFILE%\scoop\apps\git\current\bin\bash.exe です。`
- [ ] **Step 2:** テストが失敗することを確かめる
- [ ] **Step 3:** `errNoGitBash` を新しい文にする。`findGitBash` のコメントに、Scoop の shim はたどらない(Claude Code と同じ探し方のまま。利用者の判断)ことを足す。
- [ ] **Step 4:** テストが通ることを確かめる。`mise run test && mise run typecheck`
- [ ] **Step 5:** 文書を直す
  - `docs/design.md` 6.3 節: Scoop の Git では PATH の `git` が shim になり見つからないこと、環境変数で設定すること(利用者の判断)を足す。
  - 7 節の 8: 実機の結果として、Scoop の Git だけでは見つからず、環境変数で回避すること、を書く。
  - `README.md` の Windows の要件: Scoop で Git を入れたときは `CLAUDE_CODE_GIT_BASH_PATH` を設定する、と 1 行足す。
- [ ] **Step 6:** Commit `fix: Git Bash が見つからないときに Scoop の Git での設定の仕方を伝える`

### Task 3: 入力欄は Enter で送り、Shift+Enter で改行する(TSUMUGI-3)

ブランチは `feat/enter-to-send`。`origin/main` から切る。

**Files:**
- Modify: `frontend/src/features/conversation/Composer.tsx`(キーの処理、「〜で送信」の表示、送信ボタンの `title`、関数のコメント)
- Modify: `frontend/src/features/conversation/Composer.test.tsx`、`frontend/src/features/conversation/ConversationPane.test.tsx`
- Modify: `docs/design.md`(6.7 節の 283 行のあたりと、入力欄の 301 行のあたり)

**キーの決まり(macOS・Windows 共通):**

| 状況 | Enter | Shift+Enter | ⌘Enter / Ctrl+Enter |
|---|---|---|---|
| 変換中(`isComposing` か `keyCode === 229`) | 何もしない(変換の確定) | 何もしない | 何もしない |
| 候補が出ている | 候補を選ぶ(送らない) | 改行(候補は選ばない) | 送らない(既定の動き) |
| 候補が出ていない | 送る(`submit()`) | 改行 | 送らない(既定の動き) |

- 表示は、OS に関わらず「Enter で送信」、送信ボタンの `title` は「送信 Enter」にする(`keyLabel` は使わない)。

- [ ] **Step 1:** テストを書き直す(`Composer.test.tsx` と `ConversationPane.test.tsx`)
  - Enter で送り、入力欄が空になる。
  - Shift+Enter で改行し、送らない。
  - 変換中の Enter(`isComposing: true` と `keyCode: 229`)では送らない。
  - mac と windows の表の場合ごとのテスト(`%s で %o の Enter は、送る: %s`)を、新しい表に合わせる。Enter は送る、Shift+Enter は送らない、⌘Enter / Ctrl+Enter は送らない。
  - 表示は mac でも windows でも「Enter で送信」、ボタンの `title` は「送信 Enter」。
  - 候補が出ているときの Enter は候補を選んで送らない(今のテストを残す)。候補が出ているときの Shift+Enter は改行し、候補を選ばない(新しいテスト)。
  - 「当たるものが無いときは候補を出さず、Enter で改行する」は、「当たるものが無いときは候補を出さず、Enter で送る」に変える。
  - 「候補が出ているときも ⌘Enter で送る」は消す。
- [ ] **Step 2:** テストが失敗することを確かめる。`cd frontend && npx vitest run src/features/conversation`
- [ ] **Step 3:** `Composer.tsx` を表のとおりに直す。`keyLabel` を使わなくなったら、使われなくなった import を消す。ほかの所で使っているなら残す。
- [ ] **Step 4:** テストが通ることを確かめる。`mise run web-test && mise run web-lint && (cd frontend && npx tsc -b)`
- [ ] **Step 5:** `docs/design.md` を直す
  - 6.7 節の Windows の項から「Ctrl+Enter で送信」の表示の話を消す。
  - 入力欄の項を「Enter で送り、Shift+Enter で改行する(macOS・Windows 共通。利用者の判断)。変換中の Enter と、候補が出ているあいだの Enter では送らない」にする。
- [ ] **Step 6:** Commit `feat: 入力欄は Enter で送り、Shift+Enter で改行する`
