# 段階 8: TS 版に切り替える 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Go、Wails、`frontend/bindings/` を消し、`mise run test` などのタスク・CI・CLAUDE.md・`.claude/rules/`・`docs/design.md`・README を TS 版だけで成り立つようにする。

**Architecture:** 先に画面を Wails から外し(Electrobun の入口を唯一の入口にする)、次に Go と Wails の設定を消してタスクと CI を付け替える。そのあと決まりと設計書を TS 版の言葉に書き直し、最後にコードのコメントに残る Go への言及を整理する。振る舞いは変えない。

**Tech Stack:** Electrobun 2.0.8、Hutch 0.31.0、Bun、React と Vite、mise、GitHub Actions

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`(4 節の段階 8 と「Go 版を消してよい条件」、5.1 節、5.2 節、5.4 節、6 節、8 節)

## 着手の条件

spec の「Go 版を消してよい条件」: macOS の実機で、Go 版と同じ操作が一通りできること。利用者が 2026-12-25 に「一通り動いた」と確かめた。

一通りの操作: リポジトリの置き場所を決める → タスクを作る → 指示を送る → 許可確認に答える → オーケストレーターで子を作る → 差分を見て PR を作る → タスクを閉じる。

## 利用者が決めたこと(2026-12-25)

- コードのコメントに残る Go への言及は、段階 8 で整理する(T5)。

## 計画を書いた側の判断(利用者が見て直せる)

- `mise run package` は消す。dmg はリリースの workflow が作る。手元の .app は `mise run build` で `backend/build/` にできる。
- `mise run lint` は消す。backend にリンタは無く、型の検査は `typecheck`、画面は `web-lint` が受け持つ。
- 古い Go 版の Windows の job が持っていた 2 つの確かめは、`ts` の job に移す。画面のテストを Windows でも流すことと、Windows のリンクと junction のテストが飛ばされていないことの確かめ。
- `docs/fixtures/` の Go の試作(2 ファイル)は、試作の記録として残す。
- `.claude/rules/go-architecture.md` と `go-domain.md` は、中身を `ts-*.md` に移してから消す。`desktop-api.md` は `rpc-api.md` に名前を変える。
- `frontend/dist-electrobun` は `frontend/dist` に名前を変える。`createElectrobunApi` などの名前は、通り道を表すので変えない。
- README に、Go 版の状態の置き場所(`~/Library/Application Support/tsumugi`、`%AppData%\tsumugi`)はもう使わないと 1 行書く。消すのは利用者の手で。

## Global Constraints

- 振る舞いを変えない。消すのは Go・Wails とその名残だけ。
- 依存を足さない。`@wailsio/runtime` を外すだけ。
- サブエージェントは、アプリを起動しない(`mise run dev`、`hutch run dev`、`open` で .app を開く、`go run` は流さない)。`mise run build` は流してよい。テストで本物の `claude` を起動しない。利用者の dotfiles・`~/.claude/`・`~/.hutch`・アプリのデータの置き場所(Go 版の `~/Library/Application Support/tsumugi` と TS 版の `~/Library/Application Support/dev.kukv.tsumugi`)を読み書きしない。`bunx electrobun` を使わない。
- タグの push と GitHub のリリースは作らない。
- 状態の置き場所(`infra/config` の `dev.kukv.tsumugi`)は変えない。
- Windows 版は「実機で未確認」のまま、README と `docs/design.md` に書いておく。CI の `windows-latest` のテストとビルドは通しておく。
- `docs/superpowers/plans/` と `specs/` は記録として残し、書き換えない(この計画を除く)。`.gitleaksignore` は履歴を見るので残す。
- `backend/src/app/internal/` は TS のフォルダで、Go の `internal/` ではない。消さない。
- 新しい mise のタスク:
  - `dev`: `cd backend && hutch install && hutch electrobun prepare`、`cd frontend && npm run build`、`cd backend && hutch run dev`
  - `build`: 同じ前の 2 つのあとに `cd backend && hutch run build`(出力先は `backend/build/`)
  - `test`: `cd backend && hutch install && hutch test`
  - `typecheck`: `cd backend && hutch install && hutch electrobun prepare && hutch run typecheck`
  - `web-test`・`web-lint`・`storybook`: 今のまま
- 決まりは `.claude/rules/ts-*.md`・`web-*.md` に従う。コメントは日本語。

## Review Focus

1. アイコンを動かしたあとも、Windows の `launcher.exe` にアイコンが入り、macOS の .app に `AppIcon.icns` がある(T2。`mise run build` の出力と CI の `ts` の job のログで確かめる)。
2. 画面の `Api` と backend の `Requests` がずれたら、型の検査が落ちる。片方に要求を足しただけでも落ちる(T1。縮めた `contract.ts` に残す)。
3. Hutch が無い ubuntu の `web` の job が通る。画面の本物のビルドは `ts` の job が macOS と Windows で流す(T1)。
4. `windows-latest` で、リンクと junction の守りのテスト(`guard.test.ts`、`workspacedir.test.ts`)が飛ばされたら CI が落ちる(T2)。
5. 決まりと CLAUDE.md の中に、消したファイル(`go-architecture.md`、`go-domain.md`、`desktop-api.md`、`internal/`、`frontend/bindings/`)への参照が残らない(T3。grep で 0 件を確かめる)。

---

### Task 1: 画面を Wails から外す

**Files:**
- Delete: `frontend/bindings/`、`frontend/src/main.tsx`(Wails の入口)、`frontend/index.html`、`frontend/src/api/client.test.ts`、`frontend/src/app/agentEvents.test.ts`、`frontend/dist/.gitkeep`
- Rename: `frontend/src/main.electrobun.tsx` → `frontend/src/main.tsx`、`frontend/electrobun.html` → `frontend/index.html`
- Modify: `frontend/src/api/client.ts`(Wails の呼び出しと `createApi`・`toApiError` を消し、型は `backend/src/rpc/views.ts` から `import type` で読んで同じ名前で出す)
- Modify: `frontend/src/api/contract.ts`(`keyof Api` と `keyof Requests` の 2 つの一致の確かめだけを残す)
- Modify: `frontend/src/api/electrobun.ts`(型の付け替えだけ)
- Modify: `frontend/src/app/agentEvents.ts`(`connectWailsEvents` を消す)、`frontend/src/app/windowFrame.ts`(`connectWailsWindow` を消す)、`frontend/src/app/windowFrame.test.tsx`(その分のテストと `vi.mock` を消す)、`frontend/src/app/platform.ts`(`detectPlatform` を消す)、`frontend/src/app/AppProviders.tsx`(`AppProviders` を消し、`AppContextProvider` と `useApp` を残す)
- Modify: `frontend/src/ui/drag.ts`(Electrobun の CSS 変数だけにする)、`frontend/src/ui/drag.test.ts`
- Modify: `frontend/vite.config.ts`(Wails のプラグインと `server` を消し、Electrobun 向けの設定を既定にする。`outDir` は既定の `dist`)、`frontend/package.json`(`build` を今の `build:electrobun` の中身に。`build:dev`・`build:electrobun` を消す。`@wailsio/runtime` を外す)、`frontend/package-lock.json`、`frontend/tsconfig.json`(`include` は `["src"]`)、`frontend/eslint.config.js`、`frontend/src/electrobun-view.d.ts`・`frontend/tsconfig.electrobun.json`(コメントだけ)
- Modify: `backend/src/main/window.ts`・`window.test.ts`(`url` を `views://mainview/index.html` に)、`main.electrobun.tsx` を名指すコメント(`frontend/src/api/electrobun.ts`、`app/electrobunMessages.ts`、`electrobun-view.d.ts`)
- Modify: `backend/electrobun.config.ts`(`"../frontend/dist": "views/mainview"`)、`.gitignore`(`frontend/dist`)、`mise.toml`(`ts:dev`・`ts:build` の `npm run build:electrobun` を `npm run build` に)
- Modify: `.github/workflows/ci.yml` の `web` の job(「Build」を `npx tsc` にする。`build-storybook` は残す)
- Modify: `.claude/rules/web-architecture.md`、`web-ui.md`(Wails と bindings の記述を、`backend/src/rpc` を `import type` で読む形に)

**Interfaces:**
- Produces: `frontend/src/api/client.ts` は今と同じ名前を出す(`Api`、`ApiError`、`errorMessage`、`apiErrorFrom`、各 View 型)。T2 以降は Wails を前提にしない。

- [ ] **Step 1: 外す前の状態を記録する**

Run: `mise run web-test && mise run web-lint && mise run ts:build`
Expected: すべて通る。テストの件数を控える

- [ ] **Step 2: 消すテストの中身が Electrobun 側で押さえられているかを確かめる**

`client.test.ts` の「昇格の拒否も ApiError」と `closeWorkspace` の受け渡しが、`api/electrobun.test.ts` にあるかを見る。無ければ `electrobun.test.ts` に移す(同じ値で)。

- [ ] **Step 3: Files の通りに外す**

`client.ts` の型は `import type * as rpc from "../../../backend/src/rpc/views"` で読み、`export type AgentView = rpc.AgentView` のように同じ名前で出す。`backend/src/layers.test.ts` の「frontend が backend から読むのは rpc の型だけ」が `import type * as` を受け入れることを確かめる。

- [ ] **Step 4: `contract.ts` の確かめが効くことを見る**

`Requests` に仮の要求を 1 つ足して `cd frontend && npx tsc` が落ちることを見て、元に戻す。`Api` の側でも同じことをする。

- [ ] **Step 5: 通ることを確かめる**

Run: `cd frontend && npx tsc && npm run build-storybook`、`mise run web-test && mise run web-lint && mise run ts:typecheck && mise run ts:build && mise run ts:test`、`grep -rn "wailsio\|bindings" frontend/src frontend/*.ts frontend/*.js frontend/package.json`
Expected: すべて通る。画面のテストの件数は、消したテストの分だけ減る。grep は 0 件。`backend/build/stable-macos-arm64/tsumugi.app/Contents/Resources/app/views/mainview/index.html` がある

- [ ] **Step 6: Commit**

```bash
git commit -m "refactor: 画面を Wails から外し、Electrobun の入口だけにする"
```

### Task 2: Go と Wails を消し、タスクと CI を付け替える

**Files:**
- Move: `build/appicon.png` → `backend/assets/appicon.png`、`build/windows/icon.ico` → `backend/assets/icon.ico`(`git mv`)
- Modify: `backend/scripts/iconset.sh`(`src=assets/appicon.png`)、`backend/electrobun.config.ts`(`win.icon: "assets/icon.ico"` とコメント)
- Delete: `main.go`、`go.mod`、`go.sum`、`internal/`、`build/`(残り全部)、`Taskfile.yml`、`.golangci.yml`、`.octocov.yml`
- Modify: `mise.toml`(ツールの `go`・`gotestsum`・`wails3` を消す。タスクは Global Constraints の通り。`package`・`gen`・`lint`・`ts:*` を消す)
- Modify: `.gitignore`(`.task`・`.wails`・`bin`・`coverage.out`・`test-report.xml` を消す)、`renovate.json`(`:go` の preset を消す)
- Modify: `.github/workflows/ci.yml`(`lint`・`test`・`windows` の job を消す。`ts` の job は `mise run typecheck`・`test`・`build` を呼ぶ。`ts` の job に「Web test」と、Windows で守りのテストが飛ばされていないことの確かめを足す)
- Modify: `.github/workflows/release.yml`(`mise run ts:build` → `mise run build`)、`.github/scripts/pack-macos.sh`・`pack-windows.ps1`(コメントの `mise run ts:build`)

**Interfaces:**
- Consumes: T1 の画面(`npm run build`、出力先 `frontend/dist`)
- Produces: mise のタスク `dev`・`build`・`test`・`typecheck`・`web-test`・`web-lint`・`storybook`

- [ ] **Step 1: アイコンを動かし、ビルドで入ることを確かめる**

Run: `mise run ts:build`(この時点ではまだ古い名前)
Expected: 通る。`backend/build/stable-macos-arm64/tsumugi.app/Contents/Resources/AppIcon.icns` がある。`bash backend/scripts/iconset.sh` を流しても `backend/icon.iconset/` に差分が出ない

- [ ] **Step 2: Files の通りに消し、付け替える**

- [ ] **Step 3: 守りのテストが飛ばされていないことの確かめを書く**

`windows-latest` だけで、`guard.test.ts` と `workspacedir.test.ts` を流して、飛ばされたテストが 1 つでもあれば落ちる step にする。`hutch test` に引数を渡せるか、`bun test` の出力から飛ばした数が取れるかを確かめて書き方を決め、決めた理由を step のコメントに書く。

- [ ] **Step 4: 通ることを確かめる**

Run: `mise run test && mise run typecheck && mise run build && mise run web-test && mise run web-lint`、`actionlint .github/workflows/*.yml`、`git ls-files | grep -E '\.go$|^build/|^internal/'`
Expected: すべて通る。`git ls-files` は `docs/fixtures/` の 2 つだけ

- [ ] **Step 5: Commit**

```bash
git commit -m "chore: Go と Wails を消し、mise のタスクと CI を TS 版に付け替える"
```

CI での確かめ(Review Focus 1 と 4)は、コントローラが push したあと、`ts (windows-latest)` のログで「embedded Windows icon」と、守りのテストの step が通ったことを見る。

### Task 3: 決まりと CLAUDE.md を TS 版に書き直す

**Files:**
- Delete: `.claude/rules/go-architecture.md`、`.claude/rules/go-domain.md`(中身を移してから)
- Rename: `.claude/rules/desktop-api.md` → `.claude/rules/rpc-api.md`
- Modify: `.claude/rules/ts-domain.md`(`go-domain.md` の Rule と Why を取り込む)、`ts-infra.md`・`ts-app.md`(`go-architecture.md` の層・Repository・外部の境界・「外に触れるときの約束」・DI・トランザクションを置かないこと・保存のあとでイベントを出すことを取り込む)、`ts-main.md`、`error-handling.md`(TS 版に書き直す。`paths:` は `backend/src/**/*.ts`)、`rpc-api.md`(`backend/src/rpc/` が正本で、生成の手順は無い。`paths:` は `backend/src/rpc/**` と `backend/src/main/{service,views,errors,publisher}.ts`)、`testing.md`(Go の節を backend のテストの決まりに置き換える。`paths:` に `backend/**/*.test.ts` を足し、`*_test.go` を消す)、`web-architecture.md`(残った Go の言葉)
- Modify: `CLAUDE.md`(1 行目の説明、コマンドの表、4 つの原則)

**Interfaces:**
- Consumes: T2 の mise のタスク名

CLAUDE.md の 4 つの原則の新しい形(spec 5.1・5.2・5.4 節):
1. 層責務と依存方向: main → app ← infra / domain は横断・逆方向の依存禁止
2. `undefined` や `null` で「不在」を返さない: 単一値の検索で見つからないときは `NotFoundError` を投げる。公開 API で `undefined` を「不在」の意味で返したい場合は、事前にユーザ承認を得る
3. リッチドメイン: 今の文のまま
4. `backend/src/rpc/`(`schema.ts` と `views.ts`)が正本: 画面は `import type` で直接読む。生成の手順は無い

- [ ] **Step 1: Go の決まりの中身の対応表を作る**

`go-architecture.md`・`go-domain.md`・`error-handling.md`・`testing.md` の各 Rule が、書き直したあとどの `ts-*.md` のどこに入るかの表を、報告に書く。Go にしか当てはまらないもの(`%w` と `%v`、`errors.Is` など)は、TS の言い方(`cause`、`instanceof`)に直すか、要らない理由を書く。

- [ ] **Step 2: Files の通りに書き直す**

- [ ] **Step 3: 消したファイルへの参照が無いことを確かめる**

Run: `grep -rn "go-architecture\|go-domain\|desktop-api\|internal/\|frontend/bindings\|mise run gen\|wails" CLAUDE.md .claude/rules/`、`grep -rln "^paths:" -A3 .claude/rules/ | xargs grep -n "\.go"`
Expected: どちらも 0 件(`backend/src/app/internal/` を指すものは除く)

- [ ] **Step 4: Commit**

```bash
git commit -m "docs: CLAUDE.md と決まりを TS 版に書き直す"
```

### Task 4: 設計書と README を TS 版に書き直す

**Files:**
- Modify: `docs/design.md`
  - 2 節: 置き場所の名前を `backend/src/...` に。
  - 5.3 節: 技術の選び方を spec 4 節の表に。Wails を最初に選んだ理由は記録として残す。
  - 5.5 節: プラグインは SDK の `plugins` で渡す。フックと MCP は同じプロセスの中で動く。
  - 6.1 節: Electrobun 2.0.8、Hutch 0.31.0、Bun、Claude Agent SDK、React、Vite に。
  - 6.2 節: 状態の置き場所 `dev.kukv.tsumugi`。
  - 6.4〜6.6 節: SDK の `query()`、`canUseTool`、`hooks.PreToolUse`、`createSdkMcpServer`、`query.interrupt()`。通知は Electrobun の `Utils.showNotification`。押したときとバッジは macOS だけ。
  - 6.7 節と 6.9 節: Go の言葉。
  - 7 節: Windows の確かめの項目のうち、Go の exe とソケットと `wails3 build` を前提にしたものを TS 版に書き直す。「まだ確かめていない」は残す。
  - 8 節: 段階 0〜8 と spec へのリンク。
  - 9 節: 古くなった項目。
- Modify: `README.md`(「開発」の節を足す。mise で Hutch を入れること、`bunx electrobun` を使わないこと、`mise run dev`・`build`・`test`・`typecheck`・`web-test`・`web-lint`。Go 版の状態の置き場所はもう使わないことを 1 行)

- [ ] **Step 1: Files の通りに書き直す**

中身は spec と、今の `backend/src` から取る。7 節の Go 版で確かめた行は、日付つきの記録として残す。

- [ ] **Step 2: 確かめる**

Run: `grep -n "Wails\|wails\|Go \|internal/\|ws.sock\|bindings" docs/design.md README.md`
Expected: 残るのは、Wails を最初に選んだ理由と、7 節の日付つきの記録だけ。README と design.md の両方に「Windows 版は実機で未確認」の旨がある

- [ ] **Step 3: Commit**

```bash
git commit -m "docs: 設計書と README を TS 版に書き直す"
```

### Task 5: コードのコメントに残る Go への言及を整理する

**Files:**
- Modify: `backend/src/**/*.ts`、`backend/scripts/*.ts`、`frontend/src/**/*.{ts,tsx}` のコメントとテストの名前(コードは変えない)

- [ ] **Step 1: 言い換える**

- 1 行目の「(Go の internal/… に当たる)」は消す。
- 画面の「Go が返す」「相手は Go」は「バックエンド」に言い換える。
- 今も意味のある理由は、Go を指さずに理由だけを残す。例: `config.ts` の置き場所の名前、`shutdown.ts` の同期の片づけ、`quote()` の書式、`adapter.ts` の最低の版。
- テストの名前の「Go の internal/mcp/server.go のまま」は、何を固定しているかの言い方に直す。

- [ ] **Step 2: 確かめる**

Run: `grep -rn "Go の\|Go と\|Go 版\|Go が\|Wails" backend/src backend/scripts frontend/src | wc -l`、`git diff --stat`、`mise run test && mise run typecheck && mise run web-test && mise run web-lint`
Expected: grep の残りは、理由として要るものだけ(報告に一覧を書く)。差分はコメントとテストの名前だけ(`git diff -U0` で、コメントでない行が変わっていないことを見る)。テストはすべて通る

- [ ] **Step 3: Commit**

```bash
git commit -m "docs: コードのコメントから Go への言及を整理する"
```

## 実機での確かめ(利用者)

マージの前に、`mise run dev` で一通りの操作ができること(着手の条件と同じ)を、Go を消したあとの木でもう一度見る。

## 持ち越し

- Windows の実機での確かめ(`docs/design.md` 7 節)。
- 最初のタグの前に、リポジトリの設定「Allow GitHub Actions to create and approve pull requests」を有効にする。
- 本物の claude を使う smoke test(`backend/scripts/claude-smoke.ts`)は、利用者の承認を待っている。
