# 段階 1: `backend/` の雛形 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Electrobun のプロジェクト `backend/` を足し、今の `frontend/` を偽の `Api` で描く窓を開けるようにする。mise のタスクと CI（macOS と Windows）も足す。Go 版には触れない。

**Architecture:** Hutch は mise の `http` バックエンドで入れる。`frontend/` に Electrobun 向けのビルドの形（`--mode electrobun`）と入口（`electrobun.html` → `src/main.electrobun.tsx`）を足し、出力を `backend/` が `views://mainview/` に写す。この段階の画面は `testing/fakeApi` とサンプルのデータで描き、本物の RPC は段階 6 でつなぐ。

**Tech Stack:** Electrobun 2.0.8、Hutch 0.31.0（Bun 1.4.4 を同梱）、mise、Vite、React

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`（4 節の段階 1、5.1 節、6 節）

## Global Constraints

- Hutch は mise で入れる。`bunx electrobun` と Hutch の install.sh は使わない（`~/.zshrc` を書き換えるため）。利用者の dotfiles に書き込まない。
- `backend/` のパッケージの管理は npm（`hutch.config.ts` の `packageManager: "npm"`）。ロックファイルは `backend/package-lock.json` をコミットする。
- 版を固定する: `electrobun` 2.0.8、Hutch 0.31.0。npm の依存は `frontend/` と同じく正確な版で書く。
- アプリの識別子は `dev.kukv.tsumugi`、名前は `tsumugi`（状態の置き場所がこれで決まり、Go 版の `~/Library/Application Support/tsumugi` とぶつからない）。
- 窓は 1280×800、題は `tsumugi`、タイトルバーは隠す（`titleBarStyle: "hiddenInset"` か `"hidden"`。今の Go 版に近いほう）。半透明の地は付けない（スペックのノンゴール）。
- 既存の mise のタスク（`dev`、`build`、`test` など）と CI の既存のジョブは変えない。TS 版は `ts:` で始まる名前で足す。
- `frontend/` の今の Wails のビルド（`npm run build`、`npm test`、Storybook）は壊さない。

## Review Focus

1. Hutch が入っていない機械で `mise install` → Hutch が mise で入り、`~/.zshrc` は変わらない（Task 1）。
2. Windows で `mise install` と `ts:build` → Windows 用の Hutch の URL で入り、ビルドが通る（Task 3 の CI）。
3. `frontend/` の今の Wails のビルド → Electrobun の形を足しても、`npm run build` の出力と `npm test` は今のまま（Task 2）。
4. Electrobun の窓の中で、画面の OS の判定 → macOS なら `"mac"`、Windows なら `"windows"`（Task 2）。
5. `ts:dev` を `frontend` のビルドをせずに流す → 古い画面か空の窓で黙って動かず、先に画面をビルドする（Task 1 のタスクの定義）。

---

### Task 1: mise と Hutch と `backend/` の雛形

**Files:**
- Modify: `mise.toml`（`[tools."http:hutch"]` と、`ts:` のタスク）
- Create: `backend/package.json`、`backend/package-lock.json`、`backend/hutch.config.ts`、`backend/electrobun.config.ts`、`backend/tsconfig.json`、`backend/.gitignore`
- Create: `backend/src/main/window.ts`、`backend/src/main/index.ts`
- Test: `backend/src/main/window.test.ts`

**Interfaces:**
- Produces: `mainWindowOptions(): { title: string; url: string; frame: { width: number; height: number; x: number; y: number }; titleBarStyle: "hidden" | "hiddenInset" }`（`backend/src/main/window.ts`）。段階 6 で RPC を足すときにここへ `rpc` を足す。
- Produces: mise のタスク `ts:dev`、`ts:build`、`ts:test`、`ts:typecheck`。

- [ ] **Step 1: mise に Hutch を足して入れる**

`mise.toml` の `[tools]` の後ろに足す（URL と checksum は https://hutch.blackboard.sh/hutch/releases/0.31.0/manifest.json の値）:

```toml
# Electrobun のビルドの道具。install.sh は ~/.zshrc を書き換えるので、mise で入れる。
# 上げるときは https://hutch.blackboard.sh/hutch/releases/<version>/manifest.json から OS ごとの URL と sha256 を写す(Renovate では上がらない)
[tools."http:hutch"]
version = "0.31.0"
bin_path = "bin"
strip_components = 1

[tools."http:hutch".platforms]
macos-arm64 = { url = "https://hutch.blackboard.sh/hutch/builds/647ba2d311c28b5d785cbb68aec56c62bd32e595/macos-arm64/hutch.tar.gz", checksum = "sha256:cbcd604b47290325f7e930d4244dffc3d52895424b8474cbd6902ed84fb6c067" }
macos-x64 = { url = "https://hutch.blackboard.sh/hutch/builds/647ba2d311c28b5d785cbb68aec56c62bd32e595/macos-x64/hutch.tar.gz", checksum = "sha256:a29b831c5e0528d466b8317727429d982214ff73822d583ad5082e04a35a2d08" }
windows-x64 = { url = "https://hutch.blackboard.sh/hutch/builds/647ba2d311c28b5d785cbb68aec56c62bd32e595/windows-x64/hutch.tar.gz", checksum = "sha256:15808c7fa6bd8fcad06c29613d29a38610deb16f70a7fc23cbad8e90c8d82abf" }
```

Run: `mise install http:hutch && mise exec -- hutch --version && grep -c hutch ~/.zshrc`
Expected: `0.31.0` と `0`（`~/.zshrc` に hutch の行が無い）

- [ ] **Step 2: 窓の設定の失敗するテストを書く**

`backend/src/main/window.test.ts`（`bun:test`）:

```ts
import { expect, test } from "bun:test";
import { mainWindowOptions } from "./window";

test("窓は tsumugi の 1280x800 で、画面を views://mainview から読む", () => {
  const o = mainWindowOptions();
  expect(o.title).toBe("tsumugi");
  expect(o.url).toBe("views://mainview/index.html");
  expect(o.frame.width).toBe(1280);
  expect(o.frame.height).toBe(800);
});
```

- [ ] **Step 3: 雛形を書く**

- `backend/package.json`: `"name": "tsumugi-backend"`、`"private": true`、`devDependencies` に `@types/bun` と `typescript`（`frontend/` と同じ 5 系の正確な版。7 系はこの devkit の tsconfig の `baseUrl` で落ちる）。`scripts` は置かない（`hutch.config.ts` が持つ）。
- `backend/hutch.config.ts`: `packageManager: "npm"`、`electrobun: { version: "2.0.8" }`、scripts は `install`（`["hutch","install"]`）、`dev`（`["hutch","electrobun","dev"]`）、`build`（`["hutch","electrobun","build","--env=stable"]`）、`typecheck`（`["hutch","pm","exec","tsc","--noEmit","-p","."]`）。
- `backend/electrobun.config.ts`: `app: { name: "tsumugi", identifier: "dev.kukv.tsumugi", version: "0.0.1" }`、`build.mainProcess: "bun"`、`build.bun.entrypoint: "src/main/index.ts"`、`build.copy: { "../frontend/dist-electrobun": "views/mainview" }`、`mac/linux/win.bundleCEF: false`。`copy` が親のディレクトリを指せないときは、`frontend` の出力先を `backend/` の中（`backend/views-src/mainview` など、`.gitignore` 済み）にする。
- `backend/tsconfig.json`: Hutch が作る devkit の tsconfig を extends する（`hutch electrobun init` の hello-world の形）。
- `backend/.gitignore`: `.hutch/`、`.cottontail-tmp/`、`node_modules/`、`build/`、`dist/`、`artifacts/`、`*.tsbuildinfo`。
- `backend/src/main/window.ts`: `mainWindowOptions()`。`frame` の `x`、`y` は 200、100。
- `backend/src/main/index.ts`: `new BrowserWindow(mainWindowOptions())` だけ。

- [ ] **Step 4: mise のタスクを足す**

`mise.toml` に足す（`frontend` の `build:electrobun` は Task 2 で作る）:

```toml
[tasks."ts:dev"]
description = "TS 版を開発モードで起動する(画面を Electrobun 向けにビルドしてから)"
run = ["cd frontend && npm run build:electrobun", "cd backend && hutch install && hutch run dev"]

[tasks."ts:build"]
description = "TS 版をビルドする(出力先は backend/build/)"
run = ["cd frontend && npm run build:electrobun", "cd backend && hutch install && hutch run build"]

[tasks."ts:test"]
description = "TS 版のバックエンドのテストを流す"
run = "cd backend && hutch install && hutch test"

[tasks."ts:typecheck"]
description = "TS 版のバックエンドの型を検査する"
run = "cd backend && hutch install && hutch run typecheck"
```

- [ ] **Step 5: テストと型検査を通す**

Run: `mise run ts:test && mise run ts:typecheck`
Expected: PASS（Step 2 のテスト）、型エラーなし

- [ ] **Step 6: Commit**

```bash
git add mise.toml backend
git commit -m "feat: TS 版の backend の雛形と、mise で入れる Hutch を足す"
```

---

### Task 2: `frontend/` を Electrobun 向けにビルドする

**Files:**
- Modify: `frontend/vite.config.ts`（`mode === "electrobun"` のとき: Wails の Vite プラグインを外す、`base: "./"`、`build.outDir: "dist-electrobun"`、`build.rollupOptions.input: "electrobun.html"`）
- Modify: `frontend/package.json`（`"build:electrobun": "tsc && vite build --mode electrobun"`）
- Modify: `frontend/.gitignore`（`dist-electrobun/`）
- Create: `frontend/electrobun.html`（`index.html` と同じで、読む script だけ `/src/main.electrobun.tsx`）
- Create: `frontend/src/main.electrobun.tsx`
- Modify: `frontend/src/app/platform.ts`（`platformFromUserAgent` を足す）
- Test: `frontend/src/app/platform.test.ts`

**Interfaces:**
- Consumes: `fakeApi(overrides?: Partial<Api>): Api`（`frontend/src/testing/fakeApi.ts`）、`AppContextProvider`（`frontend/src/app/AppProviders.tsx`）、`createQueryClient`（`frontend/src/app/queryClient.ts`）
- Produces: `platformFromUserAgent(ua: string): Platform`（`frontend/src/app/platform.ts`）。段階 6 で、Electrobun の入口の OS の判定にそのまま使う。

- [ ] **Step 1: OS の判定の失敗するテストを書く**

`frontend/src/app/platform.test.ts` に足す:

```ts
test("Electrobun の窓では、User-Agent で OS を決める", () => {
  expect(platformFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0")).toBe("windows");
  expect(platformFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("mac");
  expect(platformFromUserAgent("")).toBe("mac");
});
```

- [ ] **Step 2: 失敗することを確かめる**

Run: `cd frontend && npx vitest run src/app/platform.test.ts`
Expected: FAIL（`platformFromUserAgent` が無い）

- [ ] **Step 3: `platformFromUserAgent` と Electrobun の入口を書く**

- `platformFromUserAgent`: `"Windows"` を含めば `"windows"`、それ以外は `"mac"`。
- `src/main.electrobun.tsx`: `createQueryClient()` の `QueryClientProvider` の中に、`AppContextProvider` を `api={fakeApi()}`、`platform={platformFromUserAgent(navigator.userAgent)}` で置き、`<App />` を描く。`src/theme/index.css` を読む。`events` と `windowFrame` は省く（何も購読しない）。ファイルの先頭に「段階 6 で本物の RPC に替えるまでの仮の入口」と 1 行書く。
- `fakeApi()` の既定の `settings()` が `ready: false` を返すなら、初回の設定画面が出る。この段階ではそれでよい。

- [ ] **Step 4: テストと、両方のビルドを確かめる**

Run: `cd frontend && npx vitest run src/app/platform.test.ts && npm test && npm run build && npm run build:electrobun && ls dist-electrobun/electrobun.html dist/index.html`
Expected: PASS、2 つの出力がある

- [ ] **Step 5: 窓で描けることを確かめる**

Run: `mise run ts:dev`（ビルドの出力の HTML の名前が `electrobun.html` のときは、Task 1 の `copy` の先で `index.html` に名前を変えるか、`mainWindowOptions().url` を合わせる。どちらにしたかを Task 1 のテストに反映する）
Expected: tsumugi の窓が開き、初回の設定画面（か、偽のデータの画面）が描かれる。開発モードのログに、Wails の runtime を読み込んだことによる例外が出ていない。出ていれば、`api/client.ts` の Wails の import を Electrobun の入口から外す（`main.electrobun.tsx` が `api/client` の実行時の値を使わないようにする）

- [ ] **Step 6: Commit**

```bash
git add frontend
git commit -m "feat: 画面を Electrobun 向けにビルドする入口を足す"
```

---

### Task 3: CI に TS 版のジョブを足す

**Files:**
- Modify: `.github/workflows/ci.yml`（`ts` のジョブを足す。既存のジョブは変えない）

**Interfaces:**
- Consumes: Task 1 の mise のタスク、Task 2 の `build:electrobun`

- [ ] **Step 1: ジョブを足す**

`ts` ジョブを、`strategy.matrix.os: [macos-latest, windows-latest]` で足す。手順:
1. Windows のときだけ `git config --global core.autocrlf false`（既存の `windows` ジョブと同じ）
2. checkout（`persist-credentials: false`。既存と同じ固定の SHA）
3. `actions/setup-node`（既存と同じ版と cache の指定）
4. `jdx/mise-action`（既存と同じ SHA）で `install_args: http:hutch`
5. `cd frontend && npm ci`
6. `mise run ts:typecheck`
7. `mise run ts:test`
8. `mise run ts:build`

- [ ] **Step 2: PR で両 OS のジョブが通ることを確かめる**

Run: `gh pr checks --watch`（この段階の PR で）
Expected: `ts (macos-latest)` と `ts (windows-latest)` が通る。Windows で `ts:build` が落ちたら、理由を PR に書き、Windows のビルドだけを `continue-on-error: true` にするかを利用者に聞く（Windows の実機の確認は後に回す、という利用者の判断があるため）

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: TS 版の型検査とテストとビルドを macOS と Windows で流す"
```
