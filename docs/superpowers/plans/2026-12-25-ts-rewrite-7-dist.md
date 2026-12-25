# 段階 7: TS 版を配る 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** タグを push すると、TS 版の macOS の dmg と Windows の置くだけの zip が GitHub Releases に出て、Scoop の定義の PR が開くようにする。あわせて、段階 6 から持ち越した 3 つを直す(片づけが上限に当たったときに claude を止める、版の確かめを窓のあとに回す、claude が無いときの文)。

**Architecture:** Electrobun の設定で、macOS は展開した形の .app(`bundleMode: "expanded"`)にし、更新の仕組みを切る(`updateAuthority: "none"`)。Windows は Electrobun のセットアップ(インストーラ)を配らず、ビルドが作る展開した木を CI で zip にまとめ、Scoop がそれを展開して置いた場所から起動する。版はタグから `backend/package.json` に書き、設定がそれを読む。

**Tech Stack:** Electrobun 2.0.8、Hutch 0.31.0、GitHub Actions(`macos-latest`・`windows-latest`・`ubuntu-latest`)、PowerShell、Scoop の定義(JSON)、`bun:test`

**Spec:** `docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md`(2 節のノンゴール、4 節の段階 7、5.3 節、6 節)

## 利用者が決めたこと(2026-12-25)

- Windows は Scoop で配る。配るのは CI で作る置くだけの zip で、Electrobun のセットアップの zip は配らない(インストーラを作らないノンゴールに合わせる)。
- `release.yml` は段階 7 で TS 版に切り替える。Go 版の exe はリリースに出さなくなる。リリースもタグもまだ無いので、使っている人はいない。

## Global Constraints

- Go のコード(`internal/`、`main.go`)、`frontend/bindings/`、Wails の設定(`build/config.yml`、`build/darwin/`、`build/windows/` の中身)は変えない。読むだけはよい。`mise run dev`・`build`・`package` などの Go 版のタスクは段階 8 まで残す。
- 依存を足さない(`backend/` も `frontend/` も)。
- サブエージェントは、アプリを起動しない(`mise run ts:dev`、`hutch run dev`、`open` で .app を開く、`go run` は流さない)。`mise run ts:build` は流してよい。テストで本物の `claude` を起動しない。利用者の dotfiles・`~/.claude/`・`~/.hutch`・アプリのデータの置き場所(Go 版の `~/Library/Application Support/tsumugi` と TS 版の `~/Library/Application Support/dev.kukv.tsumugi`)を読み書きしない。`bunx electrobun` を使わない。
- タグの push と GitHub のリリースは作らない。`release.yml` は書くだけで、流すのは利用者。
- GitHub Actions は今の書き方に合わせる。action は commit の SHA で固定し、版をコメントに書く。リリースの workflow はキャッシュを使わない。`permissions` は job ごとに必要な分だけにする。`persist-credentials: false` にする。
- リリースに置くファイルの名前:
  - macOS は `tsumugi-<版>-macos-arm64.dmg`
  - Windows は `tsumugi-<版>-windows-x64.zip`
  - 更新の仕組み用のファイル(`*-update.json`、`*.tar.zst`、`*-checksum.json`)はリリースに置かない。
- Scoop の定義(`bucket/tsumugi.json`)の形:
  - `url` は Windows の zip。`hash` はリリースから落として測った sha256。
  - `extract_dir` は zip の中の一番上のフォルダ。`shortcuts` は `[["bin\\launcher.exe", "tsumugi"]]`。
  - `notes` は「Git for Windows と Claude Code(claude)と WebView2 が要ります。」。
  - `description`・`homepage`・`license` は今の `release.yml` のまま。
- 状態の置き場所(`infra/config` の `dev.kukv.tsumugi`)は変えない。
- macOS は arm64 だけ(今の CI の `macos-latest` と同じ)。Intel の Mac は対象にしない。
- 決まりは `.claude/rules/ts-app.md`・`ts-infra.md`・`ts-main.md` に従う。コメントは日本語。

## Review Focus

1. 片づけが上限の 10 秒に当たって終えるとき、動いている claude とその子のプロセスは残らない。macOS はプロセスグループごと止める。Windows は終える前に同期で `taskkill /T /F` を流す(T1。上限に当たる偽の片づけで、kill が呼ばれることをテストで固定する)。
2. 版の確かめ(`claude --version`、上限 10 秒)を待たずに窓が出る。警告の欄は確かめが終わってから中身を返す。確かめが終わる前に要求が来ても、空の一覧を返して終わりにはしない(T2)。
3. claude が PATH に無いときに、エージェントを起動すると「版が古い」ではなく「claude を実行できません」の旨が出る(T2)。
4. タグの版が、macOS の .app の `CFBundleVersion`・`CFBundleShortVersionString` と、Windows の zip の名前と、Scoop の定義の `version` にそろう。タグの無いふだんのビルドは `0.0.1` のまま(T3、T4)。Electrobun 2.0.8 は `CFBundleShortVersionString` を出さないので、そろえるのは `CFBundleVersion` だけ(あとから plist を書き換えると署名し直しが要る。2026-12-25 に決定)。
5. Windows の zip を展開した木に `bin\launcher.exe` があり、Scoop の `extract_dir` と `shortcuts` がその木と合う。CI が zip を作って中身の一覧を出し、`bin\launcher.exe` が無ければ落ちる(T4)。

---

### Task 1: 片づけが上限に当たったら claude を止める

**Files:**
- Modify: `backend/src/app/session/cli.ts:71-81`(`Process` に `kill(): void` を足す)
- Modify: `backend/src/app/session/manager.ts`(`killAll(): void`)
- Modify: `backend/src/infra/agent/claude/process.ts`(`ClaudeProcess.kill()`)
- Modify: `backend/src/infra/proc/proc.ts:262-286`(`GroupProcess.killSync()`。Windows は `spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)])`、POSIX は今の `process.kill(-pid, "SIGKILL")`)
- Modify: `backend/src/main/shutdown.ts`(`Steps` に `killAll: () => void`。上限に当たったら、警告のあとに呼ぶ)
- Modify: `backend/src/main/compose.ts:207-211`(`killAll` に `manager.killAll()` を結ぶ)
- Test: `backend/src/app/session/manager.test.ts`、`backend/src/main/shutdown.test.ts`、`backend/src/infra/proc/proc.test.ts`、`backend/src/infra/agent/claude/process.test.ts`、app のテストの偽の `Process`(`apptest/`)

**Interfaces:**
- Produces:
  - `Process.kill(): void`: 同期で、すぐ戻る。止まるのを待たない。まだ起動していない、もう終わっている場合は何もしない。投げない。
  - `Manager.killAll(): void`: `mu` と `op` を取らずに、各 `Entry` の `proc` の `kill()` を呼ぶ。上限に当たったときは `op` が詰まっている前提なので、待てない。
  - `Steps.killAll`

- [ ] **Step 1: 落ちるテストを書く**
  - `shutdown.test.ts`「上限に当たったら killAll を呼んでから終える」: `stopAll` が解決しない偽の Steps、`timeoutMs: 20`。`run()` が解決すること、`killAll` が 1 回呼ばれたこと、警告「片づけが上限の時間までに終わらないまま終了します」が出たことを確かめる。
  - 同じファイルに「上限の前に終われば killAll を呼ばない」。
  - `manager.test.ts`「killAll は op が詰まっていても動いているプロセスをすべて kill する」: 偽の CLI で 2 つ起動し、片方の `op` を解決しない Promise で塞いでから `killAll()` を呼ぶ。両方の偽のプロセスの `kill` が呼ばれたことを確かめる。
  - 同じファイルに「killAll は起動していないエージェントでは何もしない」。
  - `proc.test.ts`(POSIX だけ。今の `spawnGroup` のテストの書き方に合わせる)「killSync はグループごと止める」: `sh -c 'sleep 30 & sleep 30'` を `spawnGroup` で起動し、`killSync()` のあとに `exited` が解決することを確かめる。子の `sleep` も残らないことを、今のテストに同じ確かめがあれば同じやり方で見る。
  - `process.test.ts`「kill は起動前と終了後に投げない」。

- [ ] **Step 2: 落ちることを確かめる**
  - Run: `cd backend && hutch test src/main/shutdown src/app/session src/infra/proc src/infra/agent/claude`
  - Expected: 足したテストが、`killAll`・`kill`・`killSync` が無いことで落ちる。

- [ ] **Step 3: 実装する**
  - `killSync` は Windows でも同期にする。上限に当たったあとはすぐ `quit()` に進むので、非同期の `taskkill` は流れ切らないため。
  - 今の `GroupProcess.kill(sig)` の振る舞いは変えない。
  - `Manager.killAll` は `ts-app.md` の Serial の決まりの例外になる。理由(上限に当たったときは `op` を待てない)をコメントに書く。`ts-app.md` の Go から変えた所の節にも 1 行足す。

- [ ] **Step 4: 通ることを確かめる**
  - Run: `mise run ts:test && mise run ts:typecheck`
  - Expected: 0 fail。型の検査もエラーなし。

- [ ] **Step 5: コミット**
  - `git commit -m "feat: TS 版で片づけが上限に当たったら claude をプロセスグループごと止める"`

### Task 2: 版の確かめを窓のあとに回し、claude が無いときの文を直す

**Files:**
- Modify: `backend/src/main/compose.ts:188`(`startupWarnings` を待たない)
- Modify: `backend/src/main/service.ts:116-119`(`warnings()` は確かめが終わるのを待ってから写しを返す)
- Modify: `backend/src/infra/agent/claude/version.ts:60-76`(`requireMinVersion`)
- Test: `backend/src/main/compose.test.ts:112,132-170`、`backend/src/main/service.test.ts`、`backend/src/infra/agent/claude/version.test.ts`

**Interfaces:**
- Consumes: 今の `startupWarnings(...)`。これは reject しない。
- Produces:
  - `Service` の Deps の `warnings` を `{ list: string[]; ready: Promise<void> }` にする。`list` と `ready` は実装が決めた名前でよい。
  - `warnings(): Promise<string[]>` は `ready` を待ってから写しを返す。RPC の `warnings` はもともと要求で、両側の上限は `Infinity`。`WarningBanner` は 1 回だけ取りにくるので、画面は変えない。

- [ ] **Step 1: 落ちるテストを書く**
  - `compose.test.ts`「版の確かめが終わる前に compose が戻る」: 偽の `checkVersion` が解決しない Promise を返しても、`compose` が戻ることを確かめる。今の `:112` の呼び出しの順の期待は、`plugin.install` が `refreshCommands` より前にある形に直す。
  - 同じファイルに「warnings は版の確かめを待って、その警告を返す」: `checkVersion` をあとで reject させ、`handlers.warnings(undefined)` の結果に Claude Code の警告が入ることを確かめる。
  - `version.test.ts`「claude を実行できないときは、版が古いではなく実行できない旨を言う」: `claude --version` が ENOENT で失敗する偽の `run` で `requireMinVersion` を呼ぶ。`ConflictError` の文に「実行できません」が入り、「版が古い」が入らないことを確かめる。版が読めたが古いときの今の文は変えない。

- [ ] **Step 2: 落ちることを確かめる**
  - Run: `cd backend && hutch test src/main src/infra/agent/claude`
  - Expected: 足したテストが落ちる。

- [ ] **Step 3: 実装する**
  - `plugin.install` は今の位置(窓の前)で待つ。コマンドの一覧の取り直しは `pluginDir` を使うので、その前にプラグインが入っている必要があるため。
  - 窓のあとに回すのは `checkVersion` だけ。
  - 文は「Claude Code(claude)を実行できません。インストールされていて PATH が通っているかを確かめてください: <原因>」にする。起動時の警告の文(`compose.ts:238-245`)と言い回しをそろえる。

- [ ] **Step 4: 通ることを確かめる**
  - Run: `mise run ts:test && mise run ts:typecheck`
  - Expected: 0 fail。

- [ ] **Step 5: コミット**
  - `git commit -m "feat: TS 版で版の確かめを待たずに窓を出し、claude が無いときの文を直す"`

### Task 3: Electrobun の配る形の設定

**Files:**
- Modify: `backend/electrobun.config.ts`
- Modify: `backend/package.json`(`"version": "0.0.1"` を足す)と `backend/package-lock.json`(`npm install` で根の版をそろえる。`hutch install` がロックファイルを書き換えないことも確かめる)
- Create: `backend/icon.iconset/`(`build/appicon.png` から `sips` で作る。`icon_16x16.png` から `icon_512x512@2x.png` までの 10 枚)
- Create: `backend/scripts/iconset.sh`(上の 10 枚を作り直す手順。`sips -z` だけを使う)

**Interfaces:**
- Produces:
  - `app.version` は `backend/package.json` の `version` から読む。T4 の `release.yml` は、ビルドの前に `npm pkg set version=<版>` で書き換える。
  - `build.mac.bundleMode: "expanded"`
  - `build.mac.icons: "icon.iconset"`
  - `build.win.icon: "../build/windows/icon.ico"`
  - `release.updateAuthority: "none"`、`release.generatePatch: false`

- [ ] **Step 1: 今のビルドの形を記録する**
  - Run: `mise run ts:build`
  - そのあと `plutil -p backend/build/stable-macos-arm64/tsumugi.app/Contents/Info.plist` と `ls -R backend/build/stable-macos-arm64/tsumugi.app/Contents | head -50` を流し、報告に貼る。
  - 今の .app は自分を展開する形で、`Contents/MacOS/launcher` は展開役。

- [ ] **Step 2: 設定を書き、アイコンを作る**
  - `import pkg from "./package.json"` などで版を読む。Hutch は設定を Bun で読むので、JSON の import が使えるはず。使えなければ `readFileSync` で読む。
  - `..` を指す `win.icon` は、`copy` が `../frontend/...` を指せているので通るはず。通らなければ `backend/icon.ico` に写して指す。

- [ ] **Step 3: ビルドして形を確かめる**
  - Run: `mise run ts:build`
  - Expected:
    - `Info.plist` の `CFBundleVersion` が `0.0.1` で、`CFBundleShortVersionString` もあれば `0.0.1`(Electrobun 2.0.8 は出さない。Review Focus 4)。
    - `Contents/Resources/AppIcon.icns`(`CFBundleIconFile` が指すもの)がある。
    - .app が展開した形になっている。`Contents/MacOS/` に bun と launcher があり、`Contents/Resources/app/` がある。
    - `backend/artifacts/` に dmg がある。
  - `backend/package.json` の版を `npm pkg set version=9.9.9` で一時的に変えてビルドし、`CFBundleVersion` が `9.9.9` になることを確かめる。確かめたら `0.0.1` に戻す。

- [ ] **Step 4: テストと型**
  - Run: `mise run ts:test && mise run ts:typecheck && git diff --exit-code -- backend/package-lock.json frontend/package-lock.json`
  - 最後の `git diff` は、コミットしたあとに `hutch install` がロックファイルを変えないことを見る。
  - Expected: 0 fail。差分なし。

- [ ] **Step 5: コミット**
  - `git commit -m "feat: TS 版を展開した形の .app にし、更新の仕組みを切り、アイコンと版を設定から付ける"`

### Task 4: CI で配るものを作り、release.yml を TS 版に切り替える

**Files:**
- Create: `.github/scripts/pack-windows.ps1`(引数は版と出力先。`backend/build/stable-win-x64/` から展開した木を探し、`tsumugi\` という一番上のフォルダの下に `bin\launcher.exe` が来る形で `Compress-Archive` にかける。中身の一覧を出す。`bin\launcher.exe` が無ければ止める)
- Modify: `.github/workflows/ci.yml`(`ts` ジョブに 2 つを足す。Windows は `pack-windows.ps1` で zip を作って `actions/upload-artifact`、macOS は dmg を `upload-artifact`。どちらも保存は 7 日)
- Modify: `.github/workflows/release.yml`(全体を書き直す)
- Modify: `README.md`(`## 入れ方`)、`docs/design.md`(2 節の 40 行目、6.10 節、372 行目の Windows の確かめ)

**Interfaces:**
- Consumes:
  - T3 の版の読み方(`backend/package.json`)。
  - ビルドの出力(`backend/build/stable-win-x64/` と `backend/artifacts/macos-arm64-tsumugi.dmg`)。Windows の出力の形はまだ見ていない。
- Produces:
  - `release.yml` の job は次の 3 つ。
    - `mac`(`macos-latest`): `npm pkg set version` → `mise run ts:build` → dmg を `tsumugi-<版>-macos-arm64.dmg` に写す → `gh release upload`
    - `windows`(`windows-latest`): 同じくビルド → `pack-windows.ps1` → zip と sha256 を出す → `gh release upload`
    - `bucket`(`ubuntu-latest`): Windows の zip をリリースから落として sha256 を測り、`windows` の job の値と比べる。Global Constraints の形で定義を書き、今と同じく API でブランチ・コミット・PR を作る。
  - リリースは最初の job が `gh release create --generate-notes --verify-tag` で作る。もう片方は `gh release upload` で足す。どちらが先に来てもよいように、作る前にリリースがあるかを確かめる。流し直しても同じ結果になる書き方にする。

- [ ] **Step 1: Windows のビルドの形を CI で見る**
  - ci.yml の `ts` ジョブの Windows に、`Get-ChildItem -Recurse -Depth 4 backend/build, backend/artifacts | Select-Object FullName, Length` を流す仮の段を足してコミットする。
  - controller がブランチを push して CI を流し、ログから展開した木の場所を読む(この計画の承認に、この push を含める)。
  - 展開した木が `build/` に無ければ、`artifacts/` の `stable-win-x64-tsumugi.tar.zst` を runner の `tar` で展開できるかを同じやり方で確かめる。
  - 読んだ形を報告に貼り、`pack-windows.ps1` の探し方をそれに合わせる。仮の段は Step 3 で消す。

- [ ] **Step 2: pack-windows.ps1 と ci.yml の段を書く**
  - 版はスクリプトの引数で受け、ふだんの CI では `0.0.1` を渡す。
  - zip の名前は `tsumugi-<版>-windows-x64.zip`。

- [ ] **Step 3: CI で zip を確かめる**
  - 仮の段を消して push し、CI の `ts (windows-latest)` で次を確かめる。
    - zip の中身の一覧に `tsumugi/bin/launcher.exe` がある。
    - Actions の成果物に、Windows の zip と macOS の dmg が上がっている。
  - CI の run の URL を報告に貼る。

- [ ] **Step 4: release.yml を書き直す**
  - 頭のコメントの前提(Actions が PR を作る許可、GITHUB_TOKEN が作った PR では CI が流れない)は残す。
  - Go と Wails の段は消す。
  - 版はタグから(`v` を外して)取り、`backend/package.json` に `npm pkg set version=<版>` で書いてからビルドする。
  - 確かめ: `actionlint` があれば流す。無ければ、YAML として読めることを `ruby -ryaml -e 'YAML.load_file(".github/workflows/release.yml")'` などで確かめる。タグは push しない。

- [ ] **Step 5: 文書を直す**
  - README の `## 入れ方`:
    - macOS は、リリースの dmg を入れる。署名していないので、初回は「システム設定 → プライバシーとセキュリティ → このまま開く」が要る。
    - Windows は今の Scoop の手順のまま。「Windows 版は実機で未確認」と書く(spec 4 節)。
    - 要るもの(`## 要るもの`)に WebView2 を足す。
  - `docs/design.md`:
    - 2 節: 「Windows は Scoop で配る」を「macOS は dmg、Windows は Scoop で配る」にする。
    - 6.10 節: 配る形(展開した .app、置くだけの zip、更新の仕組みは切る)と `release.yml` の流れを書き直す。
    - 372 行目の Windows の確かめ: 入る場所を `apps\tsumugi\current\bin\launcher.exe` にする。
  - Go 版の文書のうち、まだ Go を指す所(開発の手順など)は段階 8 で直すので触らない。

- [ ] **Step 6: コミット**
  - `git commit -m "feat: タグで TS 版の dmg と Windows の zip をリリースし、Scoop の定義を出す"`

---

## 実機の確かめ(利用者が PR の前に行う)

1. `mise run ts:build` のあと、`backend/artifacts/macos-arm64-tsumugi.dmg` を開き、アプリを /Applications に入れて Finder から開く。次の 4 つを見る。
   - アイコンが出る。
   - 起動を待たずに窓が出る(版の確かめを待たない)。
   - 警告の欄が正しい。
   - ghq のリポの候補が出て、エージェントが動く。これは段階 6 から持ち越した、Finder から開いたときに git・ghq・claude が見つかるかの確かめ。

   あわせて、ブラウザで落とした配布物も確かめる(手元のビルドには quarantine が付かない)。.app の署名の封は壊れていて(`codesign --verify --deep --strict` が失敗する。adhoc・linker-signed で `Sealed Resources=none`)、「壊れています」と出て「このまま開く」が出ないことがありうる。
   - CI の成果物 `tsumugi-macos-arm64` をブラウザで落とし、dmg から /Applications に入れて Finder から開く。
   - Gatekeeper の止め方と、「このまま開く」が効くかを記録する。`release.yml` で署名し直すかは、この結果を見て利用者が決める。
   - 結果(2026-12-25): 「壊れている」と出た。`xattr` で開けた。そこで `.github/scripts/pack-macos.sh` が .app に ad-hoc の署名をかけ直して dmg を作り直すようにした(ci.yml と release.yml)。直したあとの CI の dmg は、「このまま開く」で開けた(2026-12-25、利用者が確かめた)。
2. claude が PATH に無い環境で開く。本物のデータに触れないよう、一時的な HOME を使う。
   ```sh
   T=$(mktemp -d); touch "$T/.zshrc"
   cp -R /Applications/tsumugi.app "$T/"
   env -i HOME="$T" USER="$USER" SHELL=/bin/zsh PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="$TMPDIR" \
     "$T/tsumugi.app/Contents/MacOS/launcher"
   ```
   次の 3 つを見る。終わったら `rm -rf "$T"` で消す。
   - 窓が出る。
   - 警告の欄に「Claude Code(claude)を実行できませんでした…」が出る。
   - エージェントを作ると、落ちずに「claude を実行できません」の旨が出る。
3. エージェントが動いているときに片づけが詰まった場合を見る。10 秒の上限で終えたあと、`ps` で claude が残っていないか。詰まらせる手段が無ければ、ふつうに終えて残らないことだけを見る。
4. 段階 6 の実機の確かめで残った分(全画面の出入り、読み込みの一瞬の白い地、フォルダ選び、起動に失敗したときのログと終わり方)も、ついでに見る。
5. Windows は後で確かめる(利用者の判断)。Scoop で入れ、スタートメニューから開いて、警告の欄とエージェントを見る。上限に当たって終えたあと、タスクマネージャーに claude.exe とその子が残っていないかも見る。

## 段階 8 以降へ残すもの

- Electrobun 版の画面のバンドルに残る `@wailsio/runtime` を外す(段階 8)。
- Go・Wails・`frontend/bindings/` と Go 版の mise のタスクを消し、CLAUDE.md・`.claude/rules/`・文書を TS 版に書き直す(段階 8)。
- Windows の実機の確かめ。プロセスを Job Object で止めるか(アプリが落ちたときも claude を残さない)は、実機の結果を見て決める。
- Intel の Mac 向けのビルド(要れば)。
- 片づけが上限に当たったとき、`killAll` は起動の途中(`proc` が入る前)のエージェント、コマンドの一覧を調べる claude、`claude --version` の子を止めない(まれ。Job Object の判断とあわせて見直す)。
- `ci.yml:175` のコメント(Go の release の流れ)と CLAUDE.md の `package` の行を段階 8 で直す。
