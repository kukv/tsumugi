# リモート接続の鍵を守る(PR 2 より先に入れる保護)

## 利用者向けの要約

**守られるようになること**
tsumugi が動かすリードとエージェントは、アプリのデータの置き場所の `remote/`(鍵と、許した相手の記録)を、次の方法では読めず、書き換えられなくなる。リモート接続のオンオフに関わらず、いつも効く。
- ファイルを読む・探す・書くツール(Read、Grep、Glob、Edit、Write など)と、ファイルを外に出せるツール(Artifact など)。別名のパス、大文字と小文字の違い、リンク越し、親のフォルダを指した検索でも断る。
- macOS の Bash と、そこから動くスクリプト(サンドボックスが有効なとき)。

**守れないもの**
1. Windows の Bash と、サンドボックスをオフにしたワークスペースの Bash。パスをそのまま書いたコマンドは断るが、変数、`cd` のあとの相対パス、スクリプトを使えば読み書きできる。
2. サンドボックスの外で動くもの。利用者が `excludedCommands` に足したコマンド、MCP サーバー、Claude のフック。エージェントは worktree の `.claude/settings.json` や `.mcp.json` を Edit で書けるので、次に起動したセッションで外のコマンドを動かせる余地がある(前からある穴。この PR では直さず報告する)。
3. 利用者が自分の Claude の設定で開けた場合(`sandbox.filesystem.allowRead`、`filesystem.disabled`)。
4. 判定の直後にリンクを差し替える競争。Windows の共有名(`\\localhost\C$`)で親のフォルダを指した検索。
5. tsumugi の外で、利用者が自分で動かした Claude やほかのアプリ。

**決めたこと**(2026-12-30。どれもおすすめどおりに決まった)
1. 親のフォルダを指した検索: **断る(おすすめ)**。代わりに、ホーム全体や `/` を Grep・Glob で探せなくなる。リポや添付の検索には影響しない。通すと、検索の結果に鍵が出る。
2. Bash のコマンドの字面: **`dev.kukv.tsumugi/remote` と書いたものだけ断る(おすすめ)**。うっかりと素直な読み取りは止まる。守りの境目にはならない。弱点は上の 1。誤って断るのは、この文字列をコミットの文や `grep` に書いたとき(主に tsumugi 自身の開発)。変数や `cd` まで追う案は、2026-12-27 に「字面のガードは追いつかない」と決めたので勧めない。
3. Claude Code 自身の拒否の決まり(`Read(...)`・`Edit(...)`)も重ねる: **重ねる(おすすめ)**。公式の文書では、発言の中の `@ファイル` はフックを通らずに添付される。`ws_msg` で `@鍵のパス` を送ると、ガードだけでは素通りする恐れがある。拒否の決まりは `@` にも効く(公式に「最善努力」とある)。
4. 本物の claude での確認: Task 4 で `backend/scripts/claude-smoke.ts` に確認を足す。利用枠を少し使い、私のサンドボックスの中では流せないので、**利用者に 1 回流してもらいたい**。CI には本物の claude が無い。流すまでは「`denyRead` が実際に効く」「フォルダがまだ無いときにも効く」は未確認。

## 調べて分かったこと

コードで確かめた:
- 今は読み取りを塞いでいない。フックの matcher は `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent`(`infra/agent/claude/hook.ts`)。サンドボックスには `allowWrite` と `denyWrite` しか渡していない(`infra/agent/claude/sandbox.ts`)。
- Read と Grep・Glob が受けるパスは `file_path` と `path`。Glob の `pattern` は絶対パスや `..` でも書けるので、これも見る。
- パスを受けるほかのツール: Artifact(`file_path`、`file_paths`、`files`、`root`)、Projects(`local_path`)、Workflow(`scriptPath`)、MCP のツール。今後も増えるので、ツールの一覧ではなく全ツールを見る。
- ガードの Unix の比べ方は大文字と小文字を区別する(tsumugi-4 の指摘どおり)。
- リードには、エージェントやリポが増えるたびにサンドボックスの範囲を送り直している。送り直しにも `denyRead` を入れる必要がある。

macOS の一時フォルダの偽物で試した(Bun 1.5.0):
- 次のどれでも同じファイルを読めた: `REMOTE`、`ſ`(s の別字)、`K`(ケルビン記号)、濁点を分けた日本語、`/System/Volumes/Data/...`、`/.vol/<番号>/<番号>`、シンボリックリンク。
- `realpathSync.native` は、どれも元の正しいパスに直した。この方法で比べる。

確かめていない: `denyRead` の動き全部(型と説明だけ確認)、Windows での動き全部(CI で確かめる)、`@ファイル` が `ws_msg` 経由で開くか。

tsumugi-4 の指摘の扱い: 6 件とも入れた(matcher と親フォルダ = Task 1・2、Artifact とほかのツール = Task 1・2、大文字と小文字 = Task 1、`denyRead` = Task 3、設計書の文 = Task 5、一時ファイルも `remote/` の中なのでフォルダごと守れば足りる)。

## 通信を作る側(tsumugi-4)への約束

```ts
// backend/src/infra/config/config.ts
// 鍵と許した相手の記録の置き場所。support は appSupportDir()。フォルダは作らない。
export function remoteDir(support: fspath.Abs): fspath.Abs; // support.join("remote")
```
鍵、記録、書き込みの一時ファイルを、すべてこの下に置く。フォルダを作るのと権限(0700、0600)は PR 2 の側。`remote.json` は直下のままで、守る対象にしない。この PR を PR 2 より先にマージする。

---

# リモート接続の鍵の保護 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** リードとエージェントに、`<アプリのデータの置き場所>/remote/` を読ませず、書き換えさせない。

**Architecture:** 守るフォルダを `config.remoteDir` で 1 か所に決め、`main/spec.ts` から 3 つの柵に渡す。(1) 全ツールに掛けるガード、(2) サンドボックスの `denyRead`/`denyWrite`、(3) Claude Code の拒否の決まり。ガードの判定は `domain/guard/secret.ts`(純粋)、実パスの解決は `infra/agent/guard.ts` に置く。

**Tech Stack:** Bun、TypeScript、Claude Agent SDK 0.3.358。依存は足さない。

**Spec:** `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`(「安全について知っておくこと」)

## Global Constraints
- 鍵の生成と保存、通信、画面、Windows のサンドボックスの代わり、保存データの形、ビルドとリリースには触らない。
- 確かめられなければ拒否する(fail closed)。許可のときは今までどおり `{}` を返す。
- ワークスペースの設定やリモート接続のオンオフで、ガードの保護を分岐させない。
- テストは一時フォルダの偽物だけ。実際のデータの置き場所と本物の鍵に触れない。
- リポは public。個人情報、PC 名、手元のパスを書かない。コミットは署名必須。
- 実装と直しは Sonnet、レビューは Opus。
- 拒否の文(全部これ 1 つ): `tsumugi: リモート接続の鍵の置き場所には触れません。探す範囲に含まれるときは、範囲を狭めてください。`

## Review Focus
1. MCP のツールの入力に `command: 3` や `file_path: null` がある → 今までどおり通る(全ツールに広げたせいで「入力が読めません」と断らない。Task 2)。
2. `remote/` がまだ無い → ガードは断り、普段の作業は落ちない(Task 2)。
3. リポの中の `remote/` という名前のフォルダ、`git remote -v`、`dev.kukv.tsumugi/remote.json` → 通る(Task 1・2)。
4. リードの範囲を途中で送り直した → `denyRead` が消えない(Task 3)。
5. アプリのデータの置き場所の `attachments/` と `claude-plugin/` → 読める(Task 2・3)。

## 手元で確かめられること
手元は `bun test` と `bunx oxfmt --check`(どちらも `backend/`)。Hutch の要る型検査と lint、E2E、Windows は CI。本物の claude は Task 4 のスクリプト。

### Task 0: 計画を置く
- [ ] ブランチを `origin/main` に早送りし、この計画を `docs/superpowers/plans/2026-12-30-remote-key-protection.md` に置く。Commit `docs: リモート接続の鍵を守る計画を足す`。`git log -1 --format=%G?` で署名を確かめ、できなければ止めて報告する。

### Task 1: 守るフォルダに触れるかの判定(純粋)

**Files:** Create `backend/src/domain/guard/secret.ts`、`secret.test.ts`。Modify `backend/src/domain/guard/guard.ts`(re-export)

**Interfaces(Produces):**
```ts
export const reasonSecret: string; // 上の拒否の文
// path は解決する前のパス。covers なら、守るフォルダを含む親を指しても断る
export type SecretTarget = { readonly path: string; readonly covers: boolean };
// 道具の入力から調べるパスを取り出す。undefined は「読めない」(拒否)
export function secretTargets(tool: string, input: unknown, cwd: string, home: string, style: PathStyle): readonly SecretTarget[] | undefined;
// resolved と secret はどちらも実パス
export function touchesSecret(resolved: string, covers: boolean, secret: string, style: PathStyle): boolean;
export function mentionsSecret(text: string, secret: string, style: PathStyle): boolean;
```

**決まり:**
- 比べる形: 区切りを `/` にし、`normalize("NFD").toUpperCase().toLowerCase()`。OS を問わず大文字と小文字を区別しない(多く断る側に倒す)。Windows では要素ごとに、末尾の `.` と空白、`:` から後ろ(ドライブ文字は除く)を落とす。
- 相対パスは `cwd` からつなぐ。`~` と `~/` は `home` に直す。Windows は `canon` を通す。`..` はたたまない。
- `Read`・`Edit`・`Write`・`MultiEdit`・`NotebookEdit`: `file_path` か `notebook_path`。`covers: false`。
- `Grep`・`Glob`・`LS`: `path`(無ければ `cwd`)。`covers: true`。`Glob` の `pattern` は、最初の `*?[{` より手前のフォルダを `path` からつないで足す。その記号より後ろに `..` があれば `undefined`。
- `Bash`・`PowerShell`・`Monitor`: パスは取り出さない(`mentionsSecret` で見る)。
- ほかの全ツール: 入力の中の文字列を入れ子までたどり、1 つずつ全体をパスとみなす。`file://` は外す。改行か NUL を含むもの、4096 文字を超えるものは飛ばす。`covers: true`。ただし `/` とドライブの根そのものは飛ばす。入力の形が何でも `undefined` にしない。
- 上の 2 つの組(Read など、Grep など)は、入力が object でないか、使う項目が文字列でなければ `undefined`。無い `file_path` は空の一覧。
- `mentionsSecret`: 引用符を除き、`\` を「除いた形」と「`/` にした形」の両方で、守るフォルダの末尾 2 要素(`dev.kukv.tsumugi/remote`)を探す。`//` と `/./` はたたむ。直後が `[A-Za-z0-9._-]` なら別の名前とみなす。

- [ ] **Step 1: テストを書く。** `secret` は unix が `/Users/me/Library/Application Support/dev.kukv.tsumugi/remote`、windows が `C:\Users\me\AppData\Roaming\dev.kukv.tsumugi\remote`
```ts
test.each([
  ["そのもの", secret, false, true],
  ["中のファイル", `${secret}/key`, false, true],
  ["大文字", `${secret.replace("remote", "REMOTE")}/key`, false, true],
  ["s の別字", `${secret.replace("tsumugi", "t\u017fumugi")}/key`, false, true],
  ["親を探す", "/Users/me/Library", true, true],
  ["根を探す", "/", true, true],
  ["親を読む", "/Users/me/Library", false, false],
  ["隣の設定", `${support}/remote.json`, true, false],
  ["隣の添付", `${support}/attachments/a/x.png`, true, false],
  ["名前が似たフォルダ", `${support}/remote2/x`, true, false],
])("touchesSecret: %s", (_n, p, covers, want) => expect(touchesSecret(p, covers, secret, "unix")).toBe(want));
// windows: C:\…\remote\key、c:/…/REMOTE/key、…\remote.\key、…\remote::$INDEX_ALLOCATION\key が true
test.each([
  ["cat ~/Library/Application\\ Support/dev.kukv.tsumugi/remote/key", true],
  ["cat \"$HOME/Library/Application Support/dev.kukv.tsumugi/remote\"", true],
  ["cat /c/Users/me/AppData/Roaming/DEV.KUKV.TSUMUGI/remote/key", true],
  ["type C:\\Users\\me\\AppData\\Roaming\\dev.kukv.tsumugi\\remote\\key", true],
  ["cat x/dev.kukv.tsumugi/remote.json", false],
  ["git remote -v", false],
  ["ls remote/", false],
])("mentionsSecret: %s", …);
```
  `secretTargets` は、上の決まり 1 行につき 1 件以上。必ず入れるもの: `Grep` の `path` なし → `cwd`、`Glob` の `{ pattern: "/Users/me/Library/**/key" }` → `/Users/me/Library` の `covers: true`、`{ pattern: "*/../../x" }` → `undefined`、`Artifact` の `{ files: { a: "/s/k" }, root: "/r" }` → 両方、`mcp__x__y` の `{ command: 3, file_path: null }` → `[]`、`Read` の `{ file_path: 3 }` → `undefined`。
- [ ] **Step 2:** `cd backend && bun test src/domain/guard/secret.test.ts` → FAIL(`secret.ts` が無い)
- [ ] **Step 3:** 上の決まりどおりに書く。`pathstyle.ts` の `canon`・`isAbs` を使い、今ある `key` は変えない。
- [ ] **Step 4:** 同じコマンドと `bun test src/domain` → PASS
- [ ] **Step 5:** Commit `feat: 守るフォルダに触れる道具の呼び出しを見分ける`

### Task 2: ガードを全ツールに掛け、起動の指定から渡す

**Files:** Modify `backend/src/infra/config/config.ts`(と test)、`domain/guard/scope.ts`、`infra/agent/guard.ts`(と test)、`infra/agent/claude/hook.ts`(と test)、`infra/agent/helpers.test.ts`、`main/spec.ts`(と test)、`main/compose.ts`、`backend/scripts/claude-smoke.ts`・`claude-record.ts`(型を満たす分だけ)

**Interfaces:**
- Consumes: Task 1 の 4 つ
- Produces: `config.remoteDir(support)`、`AgentGuard.secret` と `LeadGuard.secret`(`fspath.Abs`)、`SpecDeps.remoteDir: fspath.Abs`、`canonicalPath(p: string): Promise<string>`(`infra/agent/guard.ts`)

**決まり:**
- `canonicalPath`: `resolveRealPath` でリンクをたどり、存在する一番深い所までを `realpath` の native 版で直し、残りをつなぐ。`resolveRealPath` が `""` なら `""`(拒否)。
- 1 つのパスにつき、字面のままのものと `path.normalize` したものの両方を調べる(道具が先に `..` をたたむことがあるため)。守るフォルダも `canonicalPath` で直し、直す前の形とも比べる。
- `checkTool` の順: 守るフォルダの判定 → 今までの matcher に載っていた道具だけ今までの判定 → ほかは通す。ほかの道具では、タスクも spec の承認も引かない。
- `Bash`・`PowerShell`・`Monitor` は `command` を `mentionsSecret` で見る。`cwd` が守るフォルダの中なら、どの道具でも断る。
- `PreToolUse` の matcher を外す(全ツール)。`onFailure: "block"` はそのまま。`PreSkillShellCommand` は同じ `checkTool` を通るので変えない。

- [ ] **Step 1: `guard.test.ts` にテストを書く。** 一時フォルダに `support/dev.kukv.tsumugi/remote/key`(中身は `fake`)、`attachments/x.png`、`claude-plugin/SKILL.md`、`remote.json`、worktree を作り、エージェントとリードの両方で流す
  - 断る(`reasonSecret` と比べる): Read・Grep・Glob・Edit・Write・Artifact・`mcp__fs__read`(`{ path }`)での直接のパス。`cwd` からの相対パス。`<worktree>/無いフォルダ/../..` を通るパス。worktree の中のリンク(フォルダ、ファイル、親フォルダへのリンク)。親を指す Grep と Glob。`Bash` と `Monitor` の字面。
  - `remote/` を消してから、直接のパスと親の検索をもう一度 → 断る。
  - macOS だけ(`skipIf`): `REMOTE`、濁点を分けた書き方、`/System/Volumes/Data` + パス、`/.vol/<dev>/<ino>`。
  - Windows だけ: `C:\`、`C:/`、`/c/`、`\\?\C:\`、junction。8.3 の短い名前は、作れる環境だけ。
  - 通る(`{ deny: false }`): worktree のファイルの Read と Grep、`path` なしの Grep、worktree の中の `remote/a.txt`、`attachments/x.png` と `claude-plugin/SKILL.md` と `remote.json` の Read、`Bash` の `git remote -v`、`mcp__x__y` の `{ command: 3, file_path: null }`、`ws_msg` の長い文、`WebFetch` の URL。
  - 通る道具のうち今までの matcher に無いものは、`approved` が投げる範囲でも通る(引いていないことの確かめ)。
- [ ] **Step 2:** `bun test src/infra/agent` → 足したテストが FAIL
- [ ] **Step 3:** 上の決まりどおりに書く。`hook.test.ts` の matcher のテストは「matcher が無い(全ツール)」に変え、Read の拒否が `permissionDecision: "deny"` で返るテストを足す。
- [ ] **Step 4:** `spec.test.ts` に、エージェントとリードの `guard.secret` が `/support/remote` で、サンドボックスを使わないワークスペースでも同じ、を足す。`config.test.ts` に `remoteDir` を足す。`compose.ts` は `config.remoteDir(support)` を渡す。
- [ ] **Step 5:** `cd backend && bun test` → PASS
- [ ] **Step 6:** Commit `feat: リードとエージェントのツールに、鍵の置き場所を触らせない`

### Task 3: サンドボックスと Claude Code の拒否の決まり

**Files:** Modify `domain/sandbox/sandbox.ts`、`infra/agent/claude/sandbox.ts`、`infra/agent/claude/options.ts`、`app/session/cli.ts`、`main/spec.ts`、`main/compose.ts`(`probeOptions`)、それぞれの test、`backend/scripts/*`(型を満たす分だけ)

**Interfaces:**
- Consumes: Task 2 の `SpecDeps.remoteDir`
- Produces:
```ts
// domain/sandbox/sandbox.ts
type Scope = { allowWrite; denyWrite; readonly denyRead: readonly fspath.Abs[] };
forAgent(worktree, own, secret: fspath.Abs): Scope;
forLead(own, agents, secret: fspath.Abs): Scope;
// app/session/cli.ts の StartOptions
readonly hidden: readonly fspath.Abs[]; // 読ませず、書かせないフォルダ(まだ無くてもよい)
```

- [ ] **Step 1: テストを書く**
  - `forAgent` と `forLead`: `denyRead` が `[secret]`、`denyWrite` に `secret` が入る。リードの worktree が 0 件でも入る。
  - `sandboxSettings`: `filesystem.denyRead` に入る。`allowRead` は渡さない。
  - `process.test.ts`: `applySandbox` で送り直す指定にも `denyRead` が入る。
  - `sdkOptions`: `hidden` が `/s/a b/remote` なら `disallowedTools` は `["Read(//s/a b/remote/**)", "Edit(//s/a b/remote/**)"]`。Windows の `C:\s\remote` は `//c/s/remote/**`。今ある `disallowedTools` は残る。
  - `spec`: 両方の役割で `hidden` が `[/support/remote]`。サンドボックスを使わないワークスペースでも入る。`readable`(添付)は変わらない。
- [ ] **Step 2:** `bun test src/domain/sandbox src/infra/agent/claude src/main` → 足したテストが FAIL
- [ ] **Step 3:** 書く。`readRule` のパスを直す部分を、`Edit` でも使えるように分ける。`probeOptions` の `hidden` は `[]`(モデルに道具を使わせない起動のため)。
- [ ] **Step 4:** `cd backend && bun test` → PASS
- [ ] **Step 5:** Commit `feat: 鍵の置き場所を、サンドボックスと Claude Code の拒否の決まりでも塞ぐ`

### Task 4: 本物の claude で確かめるスクリプト

**Files:** Modify `backend/scripts/claude-smoke.ts`(9c の次に段を足す)

- [ ] **Step 1:** 一時フォルダの偽の `remote/` で、次を確かめる段を書く。ガードの字面の判定に先に止められないよう、パスはスクリプトの中に書く。止めたとみなすのは、`Operation not permitted` が出て、中身の印(乱数)が出力に無いときだけ。
  - 9d: エージェントとリードの Bash のスクリプトが、読めず、書けない。
  - 9e: 起動のときに `remote/` が無く、起動のあとで作っても 9d と同じ。
  - 9f: リードの範囲を送り直したあとも、読めない。
  - 9g: 発言に `@<偽の鍵のパス>` と書いても、印が返らない(ガードを外し、`hidden` だけで見る)。
  - 9h: Read と Grep(親を指す)をガードが断る。道具が無い版なら `INCONCLUSIVE`。
  - 9i: 同じセッションで、worktree の読み書きと、偽の添付の Read ができる。
- [ ] **Step 2:** `bunx oxfmt --check` を通す。型検査は CI。
- [ ] **Step 3:** Commit `test: 鍵の置き場所を塞いだことを、本物の claude で確かめる段を足す`
- [ ] **Step 4:** PR を作る前に 1 回だけ、リードを通して利用者に流してもらう: `cd backend && hutch run scripts/claude-smoke.ts`(一部の段だけを流す方法は無いので全部を流す。選ぶ仕組みは足さない)。頼むときは、流すコマンド、使う利用枠の目安、成功したときの見え方を添える。全体レビューとすり抜けのレビューの直しが済んでから頼む。9d〜9g のどれかが FAIL なら、直し方を決めずに止めてリードに上げる(9e だけが落ちたら「アプリの起動のときに空の `remote/` を作る」案を添える)。

### Task 5: 決まりと設計書

**Files:** Modify `.claude/rules/backend-external.md`、`docs/design.md`、`docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`
- [ ] `backend-external.md`:「ガード」の matcher の行を「PreToolUse のフックは全ツールに掛ける(matcher を付けない)。担当の範囲の判定は編集とシェルと Agent だけ、鍵の置き場所の判定は全ツール」に直す。「鍵の置き場所(`config.remoteDir`)は、設定に関わらず、読み書きのどちらも断る。比べるときは OS を問わず大文字と小文字を区別しない」を足す。「サンドボックス」に「鍵の置き場所は読み取りも塞ぎ、送り直すときも外さない」を足す。Why と How to apply を合わせる。
- [ ] `docs/design.md`: 保存ファイルの所に `remote/`、サンドボックスの節に読み取りの塞ぎと残る穴、フックの表に全ツールへの判定を足す。
- [ ] リモート接続の設計書: 「今はガードもサンドボックスも読み取りを制限していないので、PR 2 で両方に足す。…matcher の決まりも、PR 2 で変える。」だけを、今の形に直す。ほかは tsumugi-4 が直すので触らない。
- [ ] Commit `docs: 鍵の置き場所の守り方を、決まりと設計書に書く`

### Task 6: 仕上げ
- [ ] 全体レビュー(Opus)と、すり抜けだけを探すレビュー(Opus、実装していない者)を別々に 1 回ずつ。後者には、要約の「守れないもの」と、この計画のパスの書き方の一覧を渡し、載っていない抜け道を探させる。
- [ ] 全体レビューの観点に、全ツールにフックが掛かっても普段の作業が目に見えて遅くならないこと、を入れる。
- [ ] 指摘を直し(Sonnet)、`cd backend && bun test`、`bunx oxfmt --check` を流す。
- [ ] Task 4 の Step 4 の確認を済ませる。
- [ ] `git push origin HEAD`、PR を作り、macOS と Windows の CI を確かめてリードに報告する。マージはしない。
