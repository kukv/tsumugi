# 決まり(`.claude/rules/`)を削る 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `.claude/rules/` を、今の約 116 KB(9 ファイル)から 46 KB 以下にする。編集のたびに読み込まれる量を減らし、要る決まりだけを短く残す。

**Architecture:** 決まりのファイルは、どれも「Rule(小見出しごとの短い箇条)/ Why / How to apply / 関連」の形にそろえる。今のコードが自分で語っていること(ファイルの地図、メソッドの一覧、配線の細部)、移行の記録、ファイル同士の重複、すぐ古くなる数字は消す。メソッドごとの例外や振る舞いは、消す前にそのメソッドのコメントにあるかを確かめ、無ければコメントに移す。`ts-` の接頭辞は Go が無くなって意味を持たないので、`backend-` に変える。

**Tech Stack:** Markdown(Claude Code の `paths:` で読み込む決まり)、TypeScript のコメント

**Spec:** 無し(利用者の依頼、2026-12-25)。判断の拠り所は CLAUDE.md の 4 つの原則と、この計画の「残す決まり」。

## 計画を書いた側の判断(利用者が見て直せる)

- 新しい形は次の 8 ファイル(合計 45.6 KB を目安)。`ts-main.md` は分けずに、アーキテクチャの「入口(main)」の小見出しに入れる。

| 新しいファイル | もと | `paths:` | 上限 |
|---|---|---|---|
| `backend-architecture.md` | ts-infra(層・Repository・DI・非同期と signal・filestore)、ts-app、ts-main | `backend/src/**/*.ts` | 10.5 KB |
| `backend-external.md`(外に触れるときの約束) | ts-infra のプロセス・git と gh・fs・OS・ガード | `backend/src/infra/**/*.ts`、`backend/scripts/**` | 6 KB |
| `backend-domain.md` | ts-domain | `backend/src/domain/**/*.ts` | 6 KB |
| `error-handling.md` | 今のもの | `backend/src/**/*.ts` | 5 KB |
| `rpc-api.md` | 今のもの | 今のものに `backend/src/main/rpc.ts` を足す | 3.8 KB |
| `testing.md` | 今のもの + 各 ts-*.md の「テスト」の節 | `backend/**/*.test.ts`、`frontend/**/*.test.{ts,tsx}`、`backend/src/**/*test/**`、`backend/src/fspathtest/**`、`backend/src/infra/agent/claude/testdata/**`、`frontend/src/testing/**` | 5.5 KB |
| `web-architecture.md` | 今のもの | 今のまま | 5 KB |
| `web-ui.md` | 今のもの(画面の骨組みは `docs/design.md` 6.7 節に任せる) | 今のまま | 3.8 KB |

- リンクと junction の決まりを `backend-external.md` に足す。今はどの決まりにも無く、コードにしか無い(`infra/agent/guard.ts`、`infra/workspacedir/workspacedir.ts`)。守りの決まりなので、短く残す価値があると判断した(約 300 B)。
- CLAUDE.md に「rules の書き方」の節を足す(原則だけを書く。メソッドに固有の例外や手順はそのメソッドのコメントに書く)。

## Global Constraints

- 振る舞いを変えない。変えるのは `.claude/rules/`、CLAUDE.md、`docs/design.md` 6.7・6.8 節、コードのコメントだけ。
- コードのコメントを変えたタスクは、`mise run test` と `mise run typecheck` を流す(画面のコメントを変えたら `mise run web-test` と `mise run web-lint` も)。
- 参考にした他のリポジトリの名前や中身を、決まり・コメント・コミット・PR に書かない。push の前に、その名前で `git grep -i` して 0 件を確かめる。
- 決まりのファイルの形: 先頭に `paths:` の frontmatter、`# 題`、`## Rule`(`###` の小見出しごとに短い箇条)、`## Why`、`## How to apply`、`## 関連`。関連は決まりのファイルと `docs/design.md` だけを指し、`docs/superpowers/` は指さない。
- 消してよいもの: ファイルやメソッドの一覧、配線の細部、移行の記録(「前の版」「段階 N」、日付つきのメモ)、ほかのファイルとの重複(持ち主のファイルに 1 か所だけ残し、ほかは 1 行の参照にする)、コードにある定数の値(版の番号、秒数)。
- 消す前に移すもの: メソッドに固有の例外と振る舞い。消す前に、そのメソッドのコメントにあるかを grep し、無ければコメントに書く(書いた先を報告に挙げる)。
- サブエージェントは、アプリを起動しない。本物の `claude` を起動しない。利用者の dotfiles・`~/.claude/`・アプリのデータの置き場所を読み書きしない。
- 日本語で書く。コミットの末尾は `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## 残す決まり(安全網)

各タスクは、受け持つファイルについて、次の決まりが残っていることを報告で 1 つずつ示す(どの行にあるか)。言い回しは短くしてよいが、決まりは落とさない。

**CLAUDE.md**: 4 つの原則(`main → app ← infra`、`undefined` や `null` で「不在」を返さない、リッチドメインと object graph、`backend/src/rpc/` が正本)。日本語で話すこと。(新)rules の書き方。

**backend-architecture.md**
- 依存の向き `main → app ← infra`、domain は何にも依存しない。app は `app` と `domain` だけを読む(`node:` と npm は使わない)。infra が app を読むのは、文全体の `import type`/`export type` だけ(`import { type X }` は値の import とみなす)。`main/` を読むのは `main/` だけ。`rpc/` は外を読まない。画面が backend から読むのは `rpc/` の型だけ。
- `electrobun` は `main/electrobun.ts` と `main/index.ts` だけ。Agent SDK と `zod` は `infra/agent/claude/` だけ。`node:child_process` は `infra/proc/proc.ts` だけ(`Bun.spawn`・`Bun.$` は使わない)。`process.platform` の分岐は infra の中だけ。`layers.test.ts` が確かめる。確かめを変えたら、見本のテストがまだ全部を捕まえることを見る。
- インターフェースは使う側(`app/<ctx>/`)に置き、`implements` で実装する。`xxxRow` は `infra/filestore` の外に出さず、読むときは `newXxx`/`parseXxx` で確かめる。
- 配線は `main/compose.ts` だけで、手で書いたコンストラクタ注入。DI コンテナもモジュールの共有の状態も持たない。`now`・`newTaskID`・`newAgentID` は注入し、app は `Date.now()` を呼ばない。
- Service は薄い orchestration(読む → 集約のメソッド → 保存 → 出す)。業務の `if` を Service や Manager に書かない。エージェントの状態の遷移は `agent.next`。コンストラクタは `Deps` を 1 つ受ける。
- I/O のメソッドは `Promise` を返し、最後に `signal?: AbortSignal` を受けて `run` に渡す。取り消し(上限切れではない)は `signal.reason` を包まずに投げる。app は取り消しを自分の `signal?.aborted` で見分け、エラーの名前で見分けない。
- `Publisher.publish` は保存が成功した後にだけ呼ぶ。新しいイベントの種類は、`main/publisher.ts` のメッセージと画面の無効化を足す。イベントのメッセージは ID と種類だけを運ぶ。
- トランザクションの仕組みは置かない。`Store` は書き込みを 1 本の Promise の鎖で並べ、一時ファイルに書いて rename し、rename に失敗したら一時ファイルを消す。
- Serial: 同じ `Serial` の `run` の中で同じ `run` を `await` しない(黙って止まる)。ロックは決めた順(op → mu)で取り、逆にしない。ロックを持ったまま呼ぶ関数は、持っているロックの `run` を呼ばない。そのロックの区間に `await` が 1 つも無いときだけ Serial なしで同期にしてよい。投げっぱなしの処理は、呼び出し元があとで待つロックを取らない。`run` の前後の同期の順に頼らない。割り込みの例(`entry.mu` と `advance` の上書き)を 1 つ残す。
- 投げっぱなしは `void f().catch((e) => console.error(...))`。処理されない reject を残さない。ログは `console.warn`/`error` で、2 番目の引数に手がかりの object。
- 入口(main): 要求の受け手は投げず、`errorMarshaler` で `Result` を返す(marshaler が落ちたら `internal`)。`maxRequestTime` は両側で `Infinity`。`Shutdown.started` のあとの要求は `conflict` で断る。Electrobun のコールバックは投げない。
- `stopAll` のあとの `ensureStarted` は `ConflictError` で断る(終える途中で claude を起こさない)。
- 片づけ: `stopAll` → 見張りを閉じる → publisher を切る、の順で 1 回だけ、上限つき。上限に当たったら `killAll` で claude の木を同期で止める。`before-quit` は同期(最初の 1 回を止めて片づけ、終わったら `quit`)。
- 利用者の環境は `System`(`realSystem()`)から取る。状態の置き場所は `appSupportDir()`(`Utils.paths.userData` は使わない)。
- `Maybe` の形の型は 1 つだけ。一部が無いこともある複数の値は、名前つきの型と `Maybe<T>` で返す。

**backend-external.md**
- `~/.claude/` の下に書かない。同梱のプラグインは、アプリが起こすセッションにだけ SDK の `plugins` で渡す。エージェントには許可のモードを渡さない(オーケストレーターだけ `default`)。
- アプリの状態は `appSupportDir()` の下だけ。リポジトリの中にアプリのファイルを置かない。
- 本体の checkout を書き換えない。してよいのは読む・`fetch`・`worktree add/remove`・`branch -D`、worktree のフォルダが無いときだけ `worktree prune`。
- エージェントの worktree では、読むほかに、`ws_branch`/`ws_spawn` の `switch -c`(保存に失敗したら戻す)と、「PR を作る」のときだけ `push --no-follow-tags -u origin <branch>`。force は使わない。
- 見張りの `status` は `git --no-optional-locks status`。
- GitHub に書くのはその push と `gh pr create` だけで、ほかの `gh` は読むだけ。
- 外のコマンドは `proc.run` だけを通し、シェルを通さない(`shell: false`)。`env` は重ねる(Windows は大文字小文字を区別しない)。0 以外の終了で投げない。
- 上限は `withTimeout(signal, ms)`。共通の助けは `proc` に置き、写さない。
- 取り消したら子を止め(`SIGKILL`/TerminateProcess)、終わるのを待ってから `signal.reason` を投げる。
- claude は `spawnGroup` で起こす(POSIX はプロセスグループ、Windows は `taskkill /T /F`。Job Object と `bun:ffi` は使わない)。`killSync` は taskkill を待つ。
- 孫がパイプを持ったままのときは、上限つきで待つのをやめ、読めた分を使う。
- `lookPath`: 作業ディレクトリと、相対や空の PATH の項目を探さない。Windows では `.exe` だけ(`.cmd`/`.bat` は使わない。claude も `claude.exe` だけ)。区切りを含む `cmd` はそのまま使う。
- 標準出力と標準エラーは UTF-8 で読む。
- ガード: PreToolUse のフックの対象の道具の一覧(`Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent`。一覧はそのまま残す)と、同じ `checkTool` を通す `PreSkillShellCommand`(Bash・PowerShell 以外の名前は拒否)。失敗したら拒否する(`onFailure: "block"`)。`EnterWorktree`/`ExitWorktree` は使わせない。`Agent` の `isolation: "worktree"` は拒否。
- 道具の名前や種類に `,` を使わない(SDK が `,` でつなぐ)。
- (新)リンクと junction: ガードはリンクをたどった本当のパスで判断する(Windows の junction もリンクとみなす)。たどれなければ拒否。消すときはリンクそのものを消し、たどらない。
- ガードのパスの書き方は、OS ではなく worktree のパスの形で決める(domain/guard)。
- OS ごとのコードは infra の中で、同じファイルの `process.platform === "win32"` で分ける。外に出す API は OS で変えない。
- signal を受けるメソッドの fs は非同期(`node:fs/promises`)。起動のときだけの関数は同期でよい。
- 壊れた保存データは `cause` つきの素の `Error`(`NotFoundError` にしない。持ち主は error-handling、ここは参照だけ)。

**backend-domain.md**
- リッチドメイン。中身の無い型は、メソッドを足すか概念ごと消す。object graph(子は持ち、ほかの集約は名前か ID)。集約に保存のためのメタデータを持たせない。
- 概念ごとに 1 つのパッケージ。入口のファイル `<pkg>/<pkg>.ts` が出し直し、ほかのパッケージは入口だけを読む。下のファイルは、入口から読んだ値を一番外の段で使わない(TDZ)。
- 相対の import に `.ts` を付けない。`import * as pkg` の名前はパッケージの名前。
- エラーは 3 種類だけ。message は `quote()` を使い、`JSON.stringify` は使わない。
- 不在を `undefined`/`null` で表さない。`zero<Type>` と `isZero()` か `Maybe<T>`。ほかの Maybe に似た型を作らない。
- 値オブジェクト: `private readonly value`(TS の private。`#` は `toEqual` が黙って通すので使わない)、private のコンストラクタ、`newXxx`/`parseXxx`/`zeroXxx`、比べるのは `equals`(`===` ではない)、Map のキーは `toString()`。
- domain と app の公開 API は値オブジェクトと集約を使い、素の `string`/`number` を使わない。例外は真偽値・`Date`・`signal`・CLI と git と GitHub とプロセスの素の値。基準を残す(確かめる決まりが無ければ素のまま。値をまたぐ決まりは、照らし合わせる関数で確かめる)。
- 集約は名前つきのファクトリで作り、ID は外から渡す。フィールドと配列は `readonly`。更新は新しい値を返す。
- 区分は文字列の union と定数と述語。モジュールの外で `===` を使わない。使っていなくても述語は残す。`parseXxx` は保存する区分だけ。`""` の扱いの 2 つの方法。
- 長さは code point で数える。`strings.ts` の助けを使い、JS の `trim`/`toLowerCase`/`sort`/`localeCompare` は使わない(ASCII だけと分かっている所を除く)。
- domain の型に `toJSON` を持たせない。domain の外で明示して変える。
- `fspath.isAbs`: Windows ではドライブ文字か UNC だけを絶対とみなす。`path.win32` でテストする。
- domain の本体が読むのは `domain/` だけ(fspath の `node:path` を除く)。npm・`Bun`・`bun:*`・`process` は使わず、`globalThis.crypto` だけ。`boundary.test.ts` が確かめる。例外を足す前に利用者に聞く。

**error-handling.md**
- 単一値の検索は `NotFoundError` を投げる。不在を `undefined`/`null` で返さない。一覧は `[]`(ファイルが無ければ 0 件)。不在を `undefined` で返す前に利用者の承認を得る。`xxxRow` は例外。
- `ValidationError`/`NotFoundError`/`ConflictError` だけ。承認なしに種類を足さない。message は `種類の文: 詳細`。`{ cause }` を付ける。
- 使い分けの表は 3 行のまま、各セルは 1 行。
- `findError(e, cls)` は `cause` と `AggregateError.errors` をたどる。
- app の domain エラーの子クラスは、画面のための情報を持ってよい。決まった文のエラーは理由の定数で、投げるたびに作る。
- infra は外のエラーを domain のエラーに包み直す。push と gh の失敗は `ConflictError` で、git と gh の理由を残し、コマンドと worktree のパスは載せず、全文はログに出す。
- Service はエラーを包まずに投げ直す。例外は、(1)業務の分かれ道のとき、(2)そのまま通すと `internal` になり、利用者が手を打てる理由が隠れるときだけ。例外はそれぞれそのメソッドのコメントに書く。
- 壊れたデータは `cause` つきの素の `Error`(`NotFoundError` にしない)。
- 変えるのは `marshalError` だけ。Service と app は `code` を選ばない。`code` の表(6 行)。`NeedBaseError`/`FetchFailedError` は `ConflictError` より先に見る。`internal`/`not_found` の message は決まった文。承認なしに `code` を足さない。

**rpc-api.md**
- `backend/src/rpc/` が契約の正本。先に変える。生成の手順は無い。画面は `import type` で読み、`frontend/src/api/contract.ts` が tsc でずれを見つける。
- `rpc/` は型と定数だけで、外を読まない。`maxRequestTime` は `Infinity`。
- 結果は `Result<T>`、エラーは `errorMarshaler` から。
- Service のメソッドは薄く(文字列 → 値オブジェクト(確かめのエラーはそのまま通す)→ app → 画面の型)、業務の判断をしない。契約に domain と app の型を出さない。投げるだけ。
- 派生値(エージェントの状態、時系列の項目、許可の状態)は domain で計算して返し、画面で計算しない。
- 画面の型の一覧は `[]` で、`null`/`undefined` にしない。
- アプリのイベントを画面に送るのは `main/publisher.ts` だけ。メッセージは ID と種類だけ。
- メソッドごとの振る舞いは `main/service.ts` と `rpc/views.ts` のコメントに書く。

**testing.md**
- 意味のあるテストだけ。「壊れたら利用者が困るか」の基準。書くテストと書かないテスト。
- `bun:test`。`instanceof` と `message`。投げるエラーごとに、少なくとも 1 つのテストで `message` を丸ごと比べる。
- 一時ディレクトリだけ(`mkdtempSync(... "tsumugi-<pkg>-")`)で、片づける。`~/.claude/`・アプリのデータの置き場所・dotfiles・利用者のワークスペースと本体の checkout に触れない。環境変数は `afterEach` で戻す。
- ふだんのテストで本物の `claude` を起動しない(`testdata/` の録画と偽のプロセス。録り直しは `backend/scripts/claude-record.ts` だけ)。本物の `gh` と GitHub を呼ばない。git は一時のリポ(裸の origin と clone)で本物を使う。
- 録画から、ホームのパス・MCP サーバーの名前・メールアドレスを消す(リポは公開)。
- macOS と Windows の両方: 絶対パスは `fspathtest`(ガードのテストを除く)。`test.skipIf(...)` は読み込みのときに決め、テストの中で `return` しない。作るのに失敗しても、確かめのためのものを片づける。
- OS をまたぐ子プロセスのテストは `process.execPath -e` を使い、`sh` や `cmd.exe` は使わない。
- app: メモリの中の偽物は `<ctx>test/fake.ts`(テストを書かない。`.test.ts` にしない)。`Recorder.waitFor` を使い、決まった時間で寝ない。`settle` はマイクロタスクだけの偽物に限る。順のテストは `await` で割り込ませる。
- domain: `describe("TestXxx")` と `test`。共通の助けは `helpers.test.ts`。
- main: `marshalError` の `code`、`[]` への変換、受け手が投げないことを確かめる。
- 画面: Vitest と Testing Library。偽の `Api` は `AppContextProvider` で渡す。利用者に見える振る舞いを確かめ、中身を確かめない。
- push の前に `mise run test`・`typecheck`・`web-lint`・`web-test`、`cd frontend && npx tsc`。

**web-architecture.md**
- `features/<ctx>/` にまとめる。`app/` は画面をまたぐもの、`api/` はクライアント、`ui/` と `theme/`、`testing/`。各 1 行で、ファイルの一覧は書かない。
- 契約の型は `backend/src/rpc/` から `import type` で読み、`api/client.ts` が出し直す。`Api` は `null` を `[]` にする。
- `electrobun/view` を読むのは `main.tsx` だけ(ESLint)。
- 画面の好み(lastSeen)は `localStorage` に置き、backend にも TanStack Query にも置かない。router は使わない。
- backend のデータは `useQuery` で読み、state に写さない。共有のフックは `features/<ctx>/`。
- `networkMode: "always"` と `refetchOnReconnect`。
- 変える要求が成功したら無効化する。backend のイベントでの無効化は `app/useAgentEvents.ts` に書く。backend の変化で古くなる新しい query key は、そこに足す。key の形は `[name, id]`。
- domain の判断を TS に写さない(入力の事前の確かめを除く)。
- DI は `AppContextProvider`/`useApp()`。一番外の段の singleton を作らない。
- `ApiError` は意味のあるときだけ `code` で分ける。`message` を解析しない。
- アプリ全体の知らせは 1 つの仕組み(`showNotice`)だけ。
- 画面は `ui/` で組む。画面で Radix を使わない。画面ごとに Story を置く。

**web-ui.md**
- `ui/` の層を Radix + Tailwind v4 + lucide の上に自分で持つ。MUI は使わない。Radix は `ui/` の中だけ。部品はデータを取らない(props だけ)。`cx`。
- 配置と見た目は `docs/design.md` 6.7 節に従う(写さずに参照する)。
- 塗りの青いボタンは主な操作だけ。「新しいタスク」のボタンは 1 つ。まれな操作はメニューに。
- ショートカット: Windows では ⌘ を Ctrl に(`keyLabel`)。ダイアログ・シート・メニューが開いているあいだと、IME の変換中は効かない。
- 言葉: 「リポジトリ」。文の終わりに「…」を付けない(切り詰めとメニューのボタンを除く)。
- 色などのトークンは `theme/index.css` の `@theme` だけ。色を直に書かない。コントラストは 4.5:1 以上。状態を色だけで表さない。`idle` を `surface-3`/`bubble` に置かない。選んだ行と触れた行の補足の文字は `ink`。ネットのフォントを使わない。
- Storybook: 部品と画面ごとに隣に Story。画面は少なくとも 通常/空/読み込み失敗。偽物は `testing/` から。MSW は使わない。a11y の addon で問題なし。CI が Storybook をビルドする。

## Review Focus

1. 消した決まりのうち、レビューの指摘から足されたもの(Serial の止まり方、ガードの道具の一覧と失敗したら拒否、`--no-optional-locks`、`--no-follow-tags`、`networkMode`、`message` を解析しない、`settle` の限り、`ensureStarted` を断る、`killAll`)が、新しいファイルに残っている。
2. メソッドに固有の例外と振る舞いを決まりから消したら、そのメソッドのコメントにある(`task` の Service の close の「途中で止まりました」、`Manager.deliver` の `QueuedError`、オーケストレーションの `spawn`/`message`/`sendFromUser`、`main/service.ts` の各メソッド)。
3. `paths:` の付け替えで、今は決まりが読み込まれているファイルが、読み込まれなくなっていない。`git ls-files` の `.ts`/`.tsx` と `testdata/*.jsonl` について、前後で何の決まりが読み込まれるかを比べる。
4. 決まりの節の名前を指すコードのコメント(`main/compose.ts:1`、`app/session/errors.test.ts:5`、`domain/errors.test.ts:55`、`app/session/manager.test.ts:757`)が、新しいファイルと節の名前を指す。
5. 決まりと CLAUDE.md の中の、ファイルへの参照とリンクがすべて今あるファイルを指す。

---

### 各タスクで流す確かめ

各タスクの最後に流し、結果を報告に書く。

```sh
wc -c .claude/rules/*.md CLAUDE.md
for f in .claude/rules/*.md; do echo "$f $(grep -c -E '^## (Rule|Why|How to apply|関連)$' "$f")"; done   # 書き直したファイルは 4
grep -rn "docs/superpowers\|段階 [0-9]\|前の版\|Go 版" .claude/rules CLAUDE.md                       # 0 件
grep -rhoE '\]\(([^)]+\.md)\)' .claude/rules | sed -E 's/.*\(([^)]+)\)/\1/' | sort -u | while read l; do [ -e ".claude/rules/$l" ] || [ -e "$l" ] || echo "DEAD $l"; done
```

### Task 1: CLAUDE.md に書き方を足し、error-handling.md を削る

**Files:**
- Modify: `CLAUDE.md`(`## 絶対に守る原則` の前に `## rules の書き方` を 3 行ほど足す)
- Modify: `.claude/rules/error-handling.md`(5 KB 以下)
- Modify: メソッドに固有の例外を移す先のコメント(`backend/src/app/task/service.ts` の close、`backend/src/app/session/manager.ts` の `deliver`、`backend/src/app/orchestration/service.ts` の `spawn`/`message`/`sendFromUser`、`promoteTask` の警告)

- [ ] **Step 1:** error-handling.md の、メソッドに固有の例外のそれぞれについて、そのメソッドのコメントにあるかを grep し、無ければコメントに書く
- [ ] **Step 2:** 残す決まりの「error-handling.md」と「CLAUDE.md」を満たすように書き直す
- [ ] **Step 3:** 確かめを流す。`mise run test && mise run typecheck`
- [ ] **Step 4:** Commit `docs: 決まりの書き方を足し、エラーの決まりを削る`

### Task 2: rpc-api.md を削る

**Files:**
- Modify: `.claude/rules/rpc-api.md`(3.8 KB 以下。`paths:` に `backend/src/main/rpc.ts` を足す)
- Modify: `backend/src/main/service.ts`、`backend/src/rpc/views.ts` のコメント(メソッドとフィールドの振る舞いが無ければ移す)

- [ ] **Step 1:** rpc-api.md の、メソッドごとの振る舞いのそれぞれについて、コメントにあるかを grep し、無ければ書く
- [ ] **Step 2:** 残す決まりの「rpc-api.md」を満たすように書き直す
- [ ] **Step 3:** 確かめを流す。`mise run test && mise run typecheck`
- [ ] **Step 4:** Commit `docs: 画面との契約の決まりを削る`

### Task 3: backend-external.md を作る

**Files:**
- Create: `.claude/rules/backend-external.md`(6 KB 以下)
- Modify: `.claude/rules/ts-infra.md`(移した節を消す。ファイルは Task 4 で消す)
- Modify: `backend/src/infra/proc/proc.ts` のコメント(決まりから消すプロセスの仕組みの細部、たとえば `taskkill /T /F` と `killSync` がコメントに無ければ書く)

- [ ] **Step 1:** ts-infra.md のプロセス・git と gh・fs・OS・ガードの節を、残す決まりの「backend-external.md」に沿って新しいファイルに書く。リンクと junction の決まりは `infra/agent/guard.ts` と `infra/workspacedir/workspacedir.ts` のコードで確かめてから書く
- [ ] **Step 2:** 確かめを流す。`mise run test && mise run typecheck`
- [ ] **Step 3:** Commit `docs: 外に触れるときの決まりを 1 つのファイルにまとめる`

### Task 4: backend-architecture.md を作り、ts-infra・ts-app・ts-main を消す

**Files:**
- Create: `.claude/rules/backend-architecture.md`(10.5 KB 以下)
- Delete: `.claude/rules/ts-infra.md`、`ts-app.md`、`ts-main.md`
- Modify: `backend/src/main/compose.ts`(起動の順を `compose()` のコメントに移す。1 行目の決まりの節への参照を直す)、`backend/src/app/session/manager.ts`(Serial のメソッドの一覧のうち、コメントに無いもの)
- Modify: `backend/src/app/session/errors.test.ts:5`、`backend/src/domain/errors.test.ts:55`、`backend/src/app/session/manager.test.ts:757`(決まりの節への参照)
- Modify: ほかの決まりの中の `ts-infra`・`ts-app`・`ts-main` へのリンク

- [ ] **Step 1:** 残す決まりの「backend-architecture.md」に沿って書く。各ファイルの「テスト」の節は Task 6 のために残しておき、ここでは移さない(Task 6 が testing.md に移す)。そのため、消す前に 3 つのファイルの「テスト」の節を `testing.md` の末尾に仮の節としてそのまま貼る
- [ ] **Step 2:** 起動の順と Serial のメソッドの一覧を、コードのコメントにあるか確かめてから移す
- [ ] **Step 3:** 確かめを流す。`grep -rn "ts-infra\|ts-app\|ts-main" .claude CLAUDE.md backend/src frontend/src` が 0 件。`mise run test && mise run typecheck`
- [ ] **Step 4:** Commit `docs: 層と依存の決まりを 1 つのファイルにまとめる`

### Task 5: ts-domain.md を backend-domain.md にして削る

**Files:**
- Rename: `.claude/rules/ts-domain.md` → `.claude/rules/backend-domain.md`(6 KB 以下)
- Modify: `backend/src/domain/id/id.ts` のコメント(`parseUUID` の受ける形が無ければ書く)、ほかの決まりの中の `ts-domain` へのリンク

- [ ] **Step 1:** 残す決まりの「backend-domain.md」に沿って書き直す。値オブジェクトにしないフィールドの一覧と業務の処理の目録とパッケージの一覧は消し、基準だけを残す。「テスト」の節は Task 4 と同じく `testing.md` の仮の節に貼る
- [ ] **Step 2:** 確かめを流す。`grep -rn "ts-domain" .claude CLAUDE.md backend/src frontend/src` が 0 件。`mise run test && mise run typecheck`
- [ ] **Step 3:** Commit `docs: domain の決まりを削り、名前を backend-domain にする`

### Task 6: testing.md に各層のテストの決まりをまとめる

**Files:**
- Modify: `.claude/rules/testing.md`(5.5 KB 以下。仮の節を取り込んで消す。`paths:` を上の表の通りに広げる)

- [ ] **Step 1:** 残す決まりの「testing.md」に沿って書き直す
- [ ] **Step 2:** `paths:` の前後で、`git ls-files` の各ファイルに読み込まれる決まりを比べ、読み込まれなくなったファイルが無いことを報告に書く(読み込まれるようになったファイルも挙げる)
- [ ] **Step 3:** 確かめを流す
- [ ] **Step 4:** Commit `docs: テストの決まりを 1 つのファイルにまとめる`

### Task 7: web-architecture.md と web-ui.md を削る

**Files:**
- Modify: `.claude/rules/web-architecture.md`(5 KB 以下)、`.claude/rules/web-ui.md`(3.8 KB 以下)
- Modify: `docs/design.md` 6.7・6.8 節(web-ui.md の画面の骨組みのうち、設計書に無いものだけを移す)

- [ ] **Step 1:** web-ui.md の画面の骨組みの各行を、`docs/design.md` 6.7 節と比べ、設計書に無い決まりを設計書に移す(移した行を報告に挙げる)
- [ ] **Step 2:** 残す決まりの「web-architecture.md」「web-ui.md」に沿って書き直す
- [ ] **Step 3:** 確かめを流す。合計が 46 KB 以下。`mise run web-test && mise run web-lint`
- [ ] **Step 4:** Commit `docs: 画面の決まりを削る`
