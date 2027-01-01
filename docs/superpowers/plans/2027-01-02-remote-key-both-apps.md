# リモート接続の鍵を、ふだんのアプリと開発モードのアプリの両方で守る Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ふだんのアプリと開発モードのアプリの、どちらのリードとエージェントからも、両方の鍵の置き場所を読めず、書き換えられないようにする。

**Architecture:** 守る置き場所を `config.remoteDir()` が自分(`dir`)とほか(`others`)に分けて返し、`compose.ts` が `[dir, ...others]` を `spec.ts` に渡す。`spec.ts` が 3 つの守り(ガード、Claude Code の拒否の決まり、サンドボックス)に全部を渡す。アプリ自身が開くのは `dir` だけ。

**Tech Stack:** TypeScript、Bun 1.5.0(`bun:test`)、Claude Agent SDK

**Spec:** この文書(リードが承認した計画)。元の守りは `docs/superpowers/plans/2026-12-30-remote-key-protection.md`

## 決まったこと(2027-01-02、利用者)

1. 守るのは、ふだんのアプリ、開発モード(`dev`)のアプリ、起動中の自分の置き場所(重なりは除く)。
2. もう片方のアプリのデータを見る操作のうち、次が新しく断られるのを受け入れる。
   - データのフォルダ全体を指した Grep・Glob・LS や、ほかの道具への受け渡し(中に鍵の置き場所を含むため)
   - もう片方の鍵の置き場所のパスを文字として含む Bash のコマンド
   - サンドボックスの中の Bash での、もう片方の鍵の置き場所の読み書き
3. 本物の Claude Code では確かめない。サンドボックスに 2 つ渡したときと、親のフォルダごと無いときは未確認として、PR に書く。

互いに守られるのは、両方のアプリがこの変更の入った版になってから。

## Global Constraints

- 判定の中身(`backend/src/domain/guard/secret.ts`)、拒否の文、保存の形、`TSUMUGI_PROFILE` に使える値は変えない。
- `backend/src/app/remote`、`backend/src/infra/remotelink`、`backend/src/infra/filestore/remotepeers.ts`、`backend/src/rpc/`、`frontend/` は触らない。`compose.ts` の変更は小さくする。
- 守りを今より弱めない。今ある鍵のテストは、型に合わせる直しだけにし、断る例を消さず、期待を変えない。
- 守りは、リモート接続のオンオフ、ワークスペースの設定、`unavailable` に関わらず掛ける。確かめられなければ断る(fail closed)。
- 守るためにフォルダを作らない。アプリは `others` を開かない。
- テストは一時フォルダの偽物だけ。アプリの本物のデータの置き場所に触れない。
- `guard.test.ts` と `hook.test.ts` の新しいテストは、Windows で飛ばさない(CI の「Security tests ran」が落ちる)。リンクを作るテストは今ある `test.skipIf(cannotSymlink)` を使う。
- 本物の鍵の置き場所のパス(アプリの識別子のフォルダ名と `remote` を区切りでつないだ文字列)を、ファイル、コマンド、コミットの文に書かない。文書では「開発モードのアプリの鍵の置き場所」のように言葉で書き、コードとテストでは `path.join` か `join` に要素を分けて渡すか、`/support/remote` のような偽のパスを使う。どうしても要るなら、書く前に止めて報告する。
- リポは public。個人情報、PC 名、手元のパス、塞いでいない穴の使い方を書かない。コミットは署名必須。
- コメント、テストの名前、コミットの文は日本語。コミットの末尾に `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`。

## Review Focus

1. 2 番目の置き場所だけが当たる → 1 番目と同じに断る(Task 1)
2. 2 番目の置き場所が、親ごと無い → 断り、ふだんの作業は通り、フォルダもできない(Task 1)
3. 2 番目の置き場所がリンク → 指す先も断る。解けない輪なら、確かめられないとして断る(Task 1)
4. もう片方のアプリの `state.json`・`remote.json`・`attachments/` → 今までどおり通る(Task 1)
5. Windows で `%LOCALAPPDATA%` が使えない → もう片方も、ホームから組んだ既定の場所を守る(Task 2)

---

### Task 1: ガードとサンドボックスが、守る置き場所を複数受ける

**Files:**
- Modify: `backend/src/domain/guard/scope.ts`、`backend/src/domain/guard/guard.ts`(型の出し直し)、`backend/src/infra/agent/guard.ts`、`backend/src/domain/sandbox/sandbox.ts`、`backend/src/main/spec.ts`
- Modify(型合わせだけ): `backend/scripts/` の `claude-smoke.ts`、`claude-record.ts`、`claude-import-probe.test.ts`(要る所だけ)と、ガードやサンドボックスの範囲を `secret` で組むテスト
- Test: `backend/src/infra/agent/guard.test.ts`、`backend/src/domain/sandbox/sandbox.test.ts`

**Interfaces:**
- Produces:
  - `export type Secrets = readonly [fspath.Abs, ...fspath.Abs[]];`(`domain/guard/scope.ts`。空を型で禁じ、渡し忘れで守りが消えないようにする)
  - `AgentGuard` と `LeadGuard` の `secret: fspath.Abs` → `secrets: Secrets`
  - `sandbox.forAgent` と `sandbox.forLead` の `secret: fspath.Abs` → `secrets: readonly fspath.Abs[]`
- この Task では `SpecDeps.remoteDir` は変えず、`spec.ts` は `secrets: [d.remoteDir]` を渡す。

- [ ] **Step 1: 落ちるテストを書く**
  - `guard.test.ts` の `describe.each(secretRoles)("守るフォルダ: %s")` の組を、役割(エージェント、リード)×位置(守るフォルダが `secrets` の 1 番目、2 番目)の 4 通りで流す。もう片方には、同じ一時の `root` の下の、親ごと無い場所(`path.join(root, "データ", "dev.kukv.tsumugi.dev", "remote")`)を渡す。中のテストは変えない。
  - 新しい `describe`「守るフォルダが 2 つ」を、エージェントとリードの両方で足す。1 つ目は `secretSetup()` の `remote`、2 つ目は上の場所。
    - 「どちらも拒否」: それぞれの鍵の `Read` と `Write`、置き場所の親の `Grep`、鍵を `cat` する `Bash` が `{ deny: true, reason: reasonSecret }`
    - 「2 つ目が親ごと無くても拒否し、フォルダを作らない」: 同じ呼び出しが拒否で、そのあと 2 つ目の親の `existsSync` が `false`。worktree の中の `Read` は `{ deny: false }`
    - 「2 つ目がリンクなら、指す先も拒否」(`skipIf(cannotSymlink)`)
    - 「2 つ目が解けないリンクの輪なら、どの道具も拒否」(`skipIf(cannotSymlink)`): worktree の中の `Read` が `{ deny: true, reason: reasonFailed }`
    - 「もう片方のデータのうち、鍵でないものは通る」: 2 つ目の親の `state.json`、`remote.json`、`attachments/x.png` の `Read` と、`attachments` の `Grep` が `{ deny: false }`
  - `sandbox.test.ts`: `forAgent` と `forLead` に 2 つ渡すと、`denyRead` が渡した順の 2 つになり、`denyWrite` に 2 つとも入る。
- [ ] **Step 2: 落ちることを見る** — `cd backend && bun test src/infra/agent/guard.test.ts src/domain/sandbox/sandbox.test.ts` → FAIL
- [ ] **Step 3: 実装する**
  - `secretDenial` は `secrets: guard.Secrets` を受け、置き場所ごとに `canonicalPath` で実パスを解く。1 つでも `""` なら `reasonFailed`。書かれた場所と実パスの全部を合わせ、今と同じ判定に掛ける。パスの書き方(`styleOf`)は先頭から選ぶ。
  - `sandbox` は `denyWrite` と `denyRead` に `...o.secrets` を入れる。コメントも複数に合わせる。
- [ ] **Step 4: 通ることを見る** — 同じコマンドと `bun test`、`bunx oxfmt --check` → PASS
- [ ] **Step 5: コミット** — `feat: 鍵の守りが、置き場所を複数受けられるようにする`

### Task 2: ふだんと開発モードの両方の置き場所を守りに渡す

**Files:**
- Modify: `backend/src/infra/config/config.ts`、`backend/src/main/compose.ts`、`backend/src/main/spec.ts`
- Test: `backend/src/infra/config/config.test.ts`、`backend/src/main/spec.test.ts`、`backend/src/main/compose.test.ts`、`backend/src/main/remotehelpers.test.ts`(`others: []` を足すだけ)、`backend/scripts/claude-import-probe.ts`(型合わせだけ)

**Interfaces:**
- Consumes: Task 1 の `Secrets`、`secrets`
- Produces:
  - `export type RemoteDir = { readonly dir: fspath.Abs; readonly others: readonly fspath.Abs[]; readonly unavailable: string | undefined };`
  - `SpecDeps` の `remoteDir: fspath.Abs` → `secrets: Secrets`

- [ ] **Step 1: 落ちるテストを書く**
  - `config.test.ts`(両 OS で流す。`HOME`・`APPDATA`・`LOCALAPPDATA` は一時の場所): `TSUMUGI_PROFILE` が `""` なら `others` は開発モード(`dev`)の鍵の置き場所だけ。`"dev"` ならふだんのものだけ。`"foo"` ならふだん、`dev` の順で両方。どれも `dir` は `others` に入らず、呼んでもフォルダはできない。
  - `config.test.ts`(Windows だけ。今ある `["", "relative\\local"]` のテストに足す): `others` が `path.join(homedir(), "AppData", "Local", "dev.kukv.tsumugi.dev", "remote")` だけ
  - `spec.test.ts`: `secrets` に `/support/remote` と `/support-dev/remote` を渡すと、サンドボックスのオンオフ、エージェントとリードのどれでも、`hidden` と `guard.secrets` が 2 つになる。サンドボックスの範囲を比べるテストにも 2 つ渡す。
  - `compose.test.ts`: 起動の指定の `hidden` と `guard.secrets` が `[自分, ほか]`。`unavailable` のときも同じ。リモート接続をオンにして自分の鍵の置き場所を使っても、ほかのフォルダはできない。
- [ ] **Step 2: 落ちることを見る** — `cd backend && bun test src/infra/config src/main` → FAIL
- [ ] **Step 3: 実装する**
  - `config.ts`: 置き場所を組む所をフォルダ名を受ける形にし、自分と、ふだん(`appID`)・開発モード(`appID` に `.dev` を付けた名前)から自分を除いたものの両方に使う。
  - `compose.ts`: `others` を受け、`spec` に `secrets: [remoteDir, ...others]` を渡す。鍵の保存と錠には今までどおり `remoteDir` だけを渡す。
  - `spec.ts`: `hidden: d.secrets`、`secrets: d.secrets`。
- [ ] **Step 4: 通ることを見る** — `bun test` と `bunx oxfmt --check` → PASS
- [ ] **Step 5: コミット** — `fix: ふだんと開発モードのアプリの、両方の鍵の置き場所を守る`

### Task 3: 文書を今の動きに合わせる

**Files:**
- Modify: `docs/design.md`(`remote/` を説明している行、6.4 節、6.5 節)、`.claude/rules/backend-external.md`(「ガード」と「サンドボックス」の鍵の行)

- [ ] **Step 1: 直す**
  - 6.4 節の残る穴から、開発モードのアプリとふだんのアプリの互いの鍵の置き場所の行を消し、守る対象を「ふだんのアプリと開発モード(`dev`)のアプリの鍵の置き場所(起動中の自分のものを含む)」と、範囲として書く。互いに守られるのは両方がこの版になってからであることと、サンドボックスに 2 つ渡したとき・親ごと無いときを本物の Claude Code で確かめていないことも書く。
  - ほかの名前については、守る対象の範囲を書くだけにし、対象の外で何ができるかを書かない。
  - rules は原則だけを書く。自分のものと、ふだん・開発モードのアプリの鍵の置き場所の全部を守ること、アプリが開くのは自分のものだけであること。
- [ ] **Step 2: 確かめる** — `grep -n "互いの" docs/design.md` に、鍵の置き場所を残る穴とする行が無い
- [ ] **Step 3: コミット** — `docs: 鍵の守りの対象を、ふだんと開発モードの両方に直す`

## 最後に

全体のレビューと安全面のレビューを、別々の担当に掛ける。直したら、その差分も別の担当のレビューに掛ける。push、PR、両 OS の CI まで進める。マージは利用者がする。
