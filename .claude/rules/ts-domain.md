---
paths: ["backend/src/domain/**/*.ts"]
---

# TS Domain

`backend/src/domain` はリッチドメインモデル指向。データの写し(貧血モデル)にしない。集約は object graph を持ち、ビジネスロジックは集約・値オブジェクトのメソッドと、同じモジュールの関数として書く。

## Rule

### リッチドメイン

- ビジネスロジックは domain に置く: ブランチ名の検証(`branch.newName`。`git check-ref-format --branch` と同じ規則)、タスク名の検証とディレクトリ名(`task.newName` / `task.Name` の `dirName`)、タスクのディレクトリ(`task.dirFor`)、タスクのブランチ名の決め方(`Task.resolveBranch`)、閉じられるかの判定(`Task.blockers` / `Task.requireClosable`)、エージェントの状態の遷移(`agent.next`)と状態の意味(`agent.isRunning`)、時系列を画面の項目に組む規則(`timeline.build`)、フックの判定(`guard.decide`)、入力欄から使えるコマンドの判定と一覧の選び方(`Command.isUsable` / `command.prefer`)、置き場所の検証(`settings.newLocations`)、リポジトリを選べるかの判定と見出し(`repo.judge` / `repo.label`)、origin の URL の読み方(`outcome.parseOriginURL`)。
- 集約に「なぜ存在するか / 何ができるか」を言えるメソッドが無いなら貧血。メソッドを持たせるか概念ごと削る。
- 集約は object graph。子を ID で持たず子そのものを持つ(`task.Task` は `readonly agent.Agent[]` を持つ。エージェントの ID の列ではない)。別の集約を指すときだけ名前や ID で持つ(`Task.workspace` は `workspace.Name`)。
- 作成日時などの永続化メタは集約に持たせない(`infra/filestore` の `xxxRow` に留める)。

### 配置

- パッケージは概念ごとに `backend/src/domain/<pkg>/` に分ける(`fspath` / `repo` / `branch` / `workspace` / `agent` / `task` / `settings` / `timeline` / `outcome` / `guard` / `command`)。テストは隣の `<file>.test.ts`。ドメインエラーは `backend/src/domain/errors.ts` に集める。
- 相対の import に拡張子の `.ts` を付けない(`import * as fspath from "../fspath/fspath"`)。`backend/src/main` と同じ書き方。
- 複数ファイルのパッケージは `<pkg>/<pkg>.ts` を窓口にする(窓口だけのファイルもある: `outcome/outcome.ts`、`timeline/timeline.ts`)。窓口はほかのファイルを re-export する。そのファイルの export が全部公開してよいものなら `export * from "./x"`、パッケージの中だけで使う export(`task` の各ファイルの本体の関数、`guard` の `foldCommand`、`timeline` の `relayInput`、`repo` の `dirLabel` など)があるなら、公開するものを名前で挙げる(`export { Candidate, judge, ... } from "./candidate"`)。
- 他のパッケージ(テストを含む)は窓口だけを import する(`"../timeline/timeline"`。`"../timeline/event"` としない)。サブファイルの export はパッケージの中向け。パッケージの中では、サブファイルどうしが直に import してよく、テストは窓口を import する(`import * as timeline from "./timeline"`)。
- サブファイルは、窓口(と窓口を経て読み込まれるほかのサブファイル)から import した値をトップレベルで使わない(関数やメソッドの中で使うのはよい)。窓口とサブファイルは互いに import し合うので、トップレベルで使うと読み込みの順によって初期化前の参照(TDZ)で落ちる。型だけの import は構わない。
- テストの中のパスを OS に合わせる補助は `backend/src/fspathtest/fspathtest.ts`(domain の外。テストからだけ使う)。

### 名前

- 型は PascalCase、関数とメソッドは camelCase(`newName`、`isZero`、`toString()`)。
- 他のパッケージからは `import * as branch from "../branch/branch"` の形で使い、`branch.newName(...)` と書く。別名はパッケージ名にする(`import * as timeline from "../timeline/timeline"`。ファイルの名前の `event` のような別名にしない)。
- 根の補助(`errors.ts`・`id.ts`・`maybe.ts`・`strings.ts`)は、パッケージではないので名前を挙げて import する(`import { quote, ValidationError } from "../errors"`、`import { equalFold } from "../strings"`)。
- 別の型の述語がパッケージの中で同じ名前の関数になってぶつかるとき(`timeline` の `Kind` の `isMessage` と `ItemKind` の述語)は、後から足す側の型の述語すべてに型の名前を前に付ける(`isItemMessage`、`isPermissionExpired`、`outcome` の `isResultPending` と `isCIPending`)。ぶつかる 1 つだけでなく、その型の述語をそろえて付ける。
- 空の値は `zero<型名>` の定数にする(`branch.zeroName`、`fspath.zeroAbs`、`settings.zeroLocations`)。

### エラー

- `errors.ts` の `DomainError` の子の `ValidationError`・`NotFoundError`・`ConflictError` だけを使う。新しい種類を足さない([error-handling](error-handling.md))。
- `message` は `種類の文: 詳細` の形。`new ValidationError("詳細")` の `message` は `"入力が正しくありません: 詳細"`。元のエラーは `{ cause }` で持つ。
- エラーの文の中の引用は `errors.ts` の `quote(s)` にする(制御文字や表示できない文字を `\t`・`\x7f`・`\u3000` のように逃がす)。`JSON.stringify` は `\x7f` を `\u007f` にするなど書き方がずれ、画面に出る文が変わるので使わない。
- 失敗しうる関数は値を返し、失敗は投げる。種類は `instanceof ValidationError` で見分ける。
- `id.ts` の `parseUUID` は形が違えば素の `Error` を投げる。文を決めるのは呼ぶ側のパッケージで、捕まえて `new ValidationError("タスクの ID \"…\" が正しくありません", { cause })` のように投げ直す。`parseUUID` は 36 文字、`urn:uuid:` 付き、`{}` で囲む、32 文字の 16 進(大文字も可)を受け付け、正規の小文字の 36 文字を返す。

### 不在

- `undefined` と `null` で「無い」を返さない(CLAUDE.md の原則 2)。見つからないときは `NotFoundError` を投げる。
- 「有無」を持つ値は、空の値(`zero<型名>`)と `isZero()` を持つ値オブジェクト(`branch.Name`、`agent.SessionID`、`fspath.Abs`)か、`maybe.ts` の `Maybe<T>`(`{ ok: true; value: T } | { ok: false }`。`Agent.session()`)で表す。`Maybe` に当たる型をほかに作らない。

### 値オブジェクト

- 集約の ID はクラス(`task.ID` / `agent.ID`。`newID` で UUIDv7、`parseID` で検証付き変換)。名前・パスなども値オブジェクトのクラス(`branch.Name`、`task.Name`、`repo.Path`、`fspath.Abs`、`workspace.Name`、`agent.Name`、`agent.SessionID`)にし、`newXxx(raw)` で生成時に検証する。検証失敗は `ValidationError`。
- 生の値は `toString()` のような取り出しメソッドで返す。
- TS の `private readonly value: string` を持つクラスにする。private のメンバーを持つクラスは TS で名目的になり、`task.ID` と `agent.ID` を取り違えない。ES の private(`#value`)は使わない。bun の `toEqual` が `#` のフィールドを見ず、違う値でも等しいと判定するため、値オブジェクトを含む集約を `toEqual` で比べると値オブジェクトの部分が黙って素通りする。
- コンストラクタは `private` にし、生成は `newXxx` / `parseXxx` と `zeroXxx` だけにする。モジュールの関数から作るため、クラスの前に `let create: (value: string) => Xxx;` を置き、クラスの `static { create = (v) => new Xxx(v); }` で受け取る(`fspath.ts`、`branch.ts`)。
- 比べるときは `equals(other)`。`===` で比べない。値オブジェクトをキーにするときは、`toString()` をキーにした `Map` にする。
- テストでは値オブジェクトも集約も `toEqual` で比べてよい(TS の private は実行時にはふつうのフィールドなので中身が比べられる)。本体のコードでは `equals` で比べる。
- **domain / app の公開メソッドの引数・戻り値は値オブジェクトと集約で表し、生の `string` / `number` を引き回さない**。例外は次のとおり:
  - 判定結果の `boolean`(`isClean()` / `isSolo()` / `isZero()` 等。VO で包まない)、時刻の `Date`、`signal`。
  - **CLI から届く記録の中身**(本文、道具の入力と出力、CLI が振った ID)。検証する規則がないので `string` / `unknown` のまま持つ: `timeline.Event` の `text` / `sessionID` / `toolUseID` / `toolName` / `input` / `output` / `requestID`、`timeline.Question` の各フィールド、`guard.Request` の各フィールド、`guard.Scope` の各フィールド(`fspath.Abs` は動いている OS で絶対パスかを決めるので、Mac 上で Windows の書き方を確かめられないため)、`guard.styleOf` の引数と、`guard` の `canon` / `key` / `isAbs` の引数と戻り値(CLI から届くパスの生の文字列を、書き方に合わせてそろえるため)、`session.Manager` の `send` の `text`、`respondPermission` と `answerQuestion` の `requestID`、`command.Command` の各フィールド(CLI が知らせるスラッシュコマンドとスキルの名前・説明・引数のヒント)。
  - **AskUserQuestion への答え**(質問の文 → 答え)。規則は「どの質問にも空でない答えがある」ことで、質問の組と照らし合わせないと決められないため、値オブジェクトにせず `timeline.answeredInput` で検証する: `timeline.Event` の `answers`、`session.Manager` の `answerQuestion` の `answers`。
  - **git やプロセスとの間の生の値**: `task.Dirtiness` の `uncommitted`(ファイル名)と `unpushed`(件数)、`session` の `StartOptions` の `env`(`K=V`)と `systemPrompt` / `model`、起動時の警告文、`outcome.Changes` の件数、コミットの件名(`outcome.Git` の `commitSubjects`)。
  - **GitHub との間の生の値**: `outcome.PullRequest` の番号・URL・題、`outcome.Check` の名前、PR を作るときの題と本文(`outcome.GitHub` の `createPullRequest`)、origin の URL から取る host / owner / name(`outcome.parseOriginURL` と `outcome.newRemote`)。
  - **`ws_*` の道具から届く、リポの指し方**: `Task.findCheckout` の `ref`。チェックアウトの名前(`br-cluster`)かリポの本体の絶対パス(`/Users/me/src/br-cluster`)のどちらでもよく、1 つの値オブジェクトでは表せないため `string` のまま受け、チェックアウトの一覧と照らし合わせて引く。
  - 例外を足すときは、検証する規則が本当にないかを確かめる。規則があるなら値オブジェクトにする。ほかの値と照らし合わせないと決められない規則(AskUserQuestion への答えなど)は、照らし合わせる側の関数で検証する。
- 一覧は型付き要素の配列・`Map` で返してよい(`readonly agent.Agent[]`、`readonly repo.Path[]`)。要素は VO・集約にし、上の例外以外で `string[]` にしない。

### 集約と更新

- 新しい集約は名前の付いた生成関数で作る(`task.createSolo`、`agent.newAgent`、`workspace.open`)。ID は引数で受け取る(採番は app に注入した `newTaskID` / `newAgentID` が行い、テストで固定できる)。
- メソッドを持つ集約はクラスにし、フィールドは公開の `readonly`、コンストラクタはフィールドの組を 1 つのオブジェクトで受ける(`new settings.Settings({ locations })`、`new command.Command({ name, description, argumentHint })`)。メソッドの無いものは `readonly` のフィールドの `type` にする(`settings.Locations`)。
- 配列は `readonly T[]` で持ち、`readonly T[]` で返す。更新のメソッドは新しい値を返し、元の値も元の配列も変えない(`Agent.withSession`、`Task.replaceAgent`)。
- 不変条件に反する操作は投げる(`Task.replaceAgent` で知らない ID は `NotFoundError`、`Task.requireClosable` で未コミット・未 push があれば `ConflictError`)。

### 区分

- `type Status = "stopped" | "starting" | ...` の文字列の union と、その定数(`statusStopped`)、述語の関数(`isWaiting(s)`)を同じモジュールに置く。
- **区分の判定は述語の関数で表し、モジュールの外で `===` で比べない**。`a.status === agent.statusWaiting` と書かず `agent.isWaiting(a.status)` と書く。複数の値にまたがる意味も述語にする(`isRunning` は starting / idle / working / waiting)。述語が足りなければ、外側で比べる前に区分のモジュールに足す。
- **区分の意味を表す述語は、呼び出し元が無くても消さない**(`agent.isStarting` 等)。参照ゼロでもデッドコード扱いしない。
- `parseXxx(raw)` は、保存された文字列を検証して戻す区分にだけ置く(`agent.parseStatus`、`timeline.parseKind`)。要らない区分(`outcome.State` など)に足さない。
- 空の `""` の扱いは 2 通りにする。`""` が区分の値の 1 つとして意味を持つもの(`repo.Problem` の `problemNone` =「選べる」)は、union に `""` を入れて定数を置く。`""` が「この項目では使わない」だけのもの(`timeline.Event` の `role` や `outcome`、`timeline.Item` の `permission`)は union に入れず、フィールドの型を `Role | ""` にし、述語も `Role | ""` を受ける(`isUser(r: Role | "")`)。

### 文字数

- 文字を数えるところはコードポイントで数える(`[...s].length`、`for (const r of s)`)。`s.length`(UTF-16 の単位)で数えない。
- 空白の判定・前後の空白の除去・小文字化・大文字と小文字を区別しない比較・並べ替えの比較は `strings.ts` の補助(`isSpace`・`trimSpace`・`toLower`・`equalFold`・`compare`)を使う。İ(U+0130)・ı(U+0131)・K(U+212A)・ſ(U+017F)・U+0085・U+FEFF のように JS とずれやすい文字のテストを `strings.test.ts` に置く。同じ補助を各パッケージに書き直さない。
- JS の `trim` / `toLowerCase` / `sort`(比べる関数なし)/ `localeCompare` を、この補助と同じ結果が要るところで使わない。`trim` は U+FEFF を落として U+0085 を残し、`toLowerCase` は İ を 2 文字にして語末の Σ を ς にし、`sort` と `<` は UTF-16 の単位で比べ、`localeCompare` は言語の設定で変わる。app と infra も同じところはこれを使う(ASCII だけと決まっているところは JS のままでよい)。

### 時刻と JSON

- 値オブジェクトと集約は TS の private のフィールドを持つクラスなので、`JSON.stringify` に渡しても保存や画面の形にならない。domain の外(app・infra・画面への変換)で JSON にするときは、`toString()` やフィールドで素の値に詰め替える。domain に `toJSON` を足さない。
- 時刻は `Date`、時間の長さはミリ秒の `number`。
- CLI から届く JSON の値は `unknown` で持つ。
- ID の採番は `id.ts` の `newUUIDv7(now?)`、採番の時刻は `uuidV7Time`(ミリ秒まで)。乱数は `globalThis.crypto.getRandomValues`。

### パス

- `fspath.isAbs` はドライブ文字(`C:\`)か UNC(`\\srv\share`)で始まるものだけを Windows の絶対パスにする。Windows では node の `isAbsolute` が `\a` や `/c/Users` のようにボリュームの無いものも絶対パスにするので、それを拒む。判定は `isAbs(raw, path.win32)` のように `node:path` の実装を渡して Mac でも確かめる。

### 依存の境界

- domain の本体(`.test.ts` 以外)は `backend/src/domain/` の中だけを import する。例外は `fspath/fspath.ts` の `node:path` だけ。
- npm の依存を足さない(要りそうならユーザに確認する)。Bun と Electrobun に固有の API(`Bun`、`bun:*`)と `process` は本体で使わない(テストでは使ってよい)。`globalThis` を経て使ってよいのは `globalThis.crypto` だけ。
- `boundary.test.ts` がこれを確かめる(`Bun` と `process` は `Bun.x` の形に限らず名前そのものを探す)。検査の正規表現を変えたら、同じファイルの見本のテストで拾うべきものを全部拾うことを確かめる。例外を足すときは、その表を直す前にユーザに確かめる。

### テスト

- テストは今のファイルの形に合わせる: `describe("TestXxx", ...)` の中に、場合ごとの `test(...)` を並べる(表の行に名前が無ければ入力の値を `quote` したものを `test` の名前にする)。
- エラーを投げるテストは、少なくとも 1 つは `message` まで比べる。
- パッケージの中のテストで共有する補助は、`<pkg>/helpers.test.ts` に置く(`task/helpers.test.ts`)。テストは置かない。`.test.ts` にするのは、本体とみなされて境界テストにかからないようにするため(`fspathtest` のように domain の外を import する)。

## Why

- 貧血モデルにすると判定がサービスや main に流れ出し、同じ規則が何か所にも書かれる。
- 値オブジェクトを公開 API に通すと、検証済みの値しか流れず、引数の取り違え(タスクの ID とエージェントの ID、ブランチ名とワークスペース名等)が型で防げる。
- CLI から届く記録は CLI の都合で形が決まり、tsumugi が守らせる規則がない。包んでも検証が空になるだけなので、生のまま運ぶ。
- `===` 比較を外に散らすと、区分を増やしたときにすべての比較箇所を探すことになる。述語はその区分が表すべき意味そのものなので、今呼ばれていなくても残す。
- 新しい値を返せば呼び出し元の値は壊れない。配列を共有したまま書き換えると、元の集約まで書き換わる。
- TS の型は構造的なので、private のメンバーが無いと同じ形の別の値オブジェクトを取り違える。`#` ではなく TS の private にするのは、テストの `toEqual` で中身まで比べられるようにするため。
- `s.length` は UTF-16 の単位なので、絵文字で文字の数と 1 ずれる。
- domain が外に依存すると、domain の規則が外の都合で変わる。テストで落とせば、気付かずに依存することがない。

## How to apply

✅ `throw new ValidationError(\`ブランチ名 ${quote(raw)} は使えません（${reason}）\`)` / `agent.isRunning(a.status)` / `t.requireClosable(d)` / `a.equals(b)` / `new Map([[a.toString(), v]])` / `[...name].length` / `branch.zeroName.isZero()`
❌ `a.status === agent.statusStopped` / 公開メソッドが `branch: string` や `repo: string` を受ける / `Task` がエージェントの ID の列だけを持ち、サービスで引き直して判定する / 集約の配列をその場で書き換える / `throw new Error("…")`(`parseUUID` 以外) / `JSON.stringify(raw)` をエラーの文に使う / `a === b` で値オブジェクトを比べる / `name.length` で文字数を数える / `return undefined` で不在を表す / domain の本体で `Bun.spawnSync` を呼ぶ

## 関連

- 設計: [docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md](../../docs/superpowers/specs/2026-12-24-typescript-rewrite-design.md) 5.2 節
- rule: [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-2-domain.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-2-domain.md)
