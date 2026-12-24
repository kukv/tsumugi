---
paths: ["backend/src/domain/**/*.ts"]
---

# TS Domain

`backend/src/domain` は Go の `internal/domain` を TS に移したもの。考え方(リッチドメイン、集約は object graph、述語を消さない、値オブジェクトで引数を表す、など)は [go-domain](go-domain.md) と同じ。ここには TS での書き方だけを置く。

## Rule

### 配置

- Go の `internal/domain/<pkg>/<file>.go` → `backend/src/domain/<pkg>/<file>.ts`。テストは隣の `<file>.test.ts`。`internal/domain/errors.go` → `backend/src/domain/errors.ts`。
- 相対の import に拡張子の `.ts` を付けない(`import * as fspath from "../fspath/fspath"`)。`backend/src/main` と同じ書き方。
- 複数ファイルのパッケージは `<pkg>/<pkg>.ts` を窓口にする(Go の `<pkg>.go` の中身もここに置く。Go に `<pkg>.go` が無いパッケージは窓口だけのファイルにする: `outcome/outcome.ts`、`timeline/timeline.ts`)。窓口はほかのファイルを re-export する。そのファイルの export が全部公開してよいものなら `export * from "./x"`、パッケージの中だけで使う export(`task` の各ファイルの本体の関数、`guard` の `foldCommand`、`timeline` の `relayInput`、`repo` の `dirLabel` など)があるなら、公開するものを名前で挙げる(`export { Candidate, judge, ... } from "./candidate"`)。
- 他のパッケージ(テストを含む)は窓口だけを import する(`"../timeline/timeline"`。`"../timeline/event"` としない)。サブファイルの export はパッケージの中向け。パッケージの中では、サブファイルどうしが直に import してよく、テストは窓口を import する(`import * as timeline from "./timeline"`)。
- サブファイルは、窓口(と窓口を経て読み込まれるほかのサブファイル)から import した値をトップレベルで使わない(関数やメソッドの中で使うのはよい)。窓口とサブファイルは互いに import し合うので、トップレベルで使うと読み込みの順によって初期化前の参照(TDZ)で落ちる。型だけの import は構わない。
- Go の `internal/fspathtest` に当たるテストの補助は `backend/src/fspathtest/fspathtest.ts`(domain の外。テストからだけ使う)。

### 名前

- 型は Go と同じ PascalCase。関数とメソッドは Go の名前の先頭を小文字にする(`NewName` → `newName`、`IsZero` → `isZero`、`String()` → `toString()`)。
- 他のパッケージからは `import * as branch from "../branch/branch"` の形で使い、`branch.newName(...)` と書く。別名はパッケージ名にする(`import * as timeline from "../timeline/timeline"`。ファイルの名前の `event` のような別名にしない)。
- 根の補助(`errors.ts`・`id.ts`・`maybe.ts`・`strings.ts`)は、パッケージではないので名前を挙げて import する(`import { quote, ValidationError } from "../errors"`、`import { equalFold } from "../strings"`)。
- Go では型のメソッドなのでぶつからない述語(`Kind.IsMessage` と `ItemKind.IsMessage`)が、TS でパッケージの中の同じ名前の関数になってぶつかるときは、後から足す側の型の述語すべてに型の名前を前に付ける(`isItemMessage`、`isPermissionExpired`、`outcome` の `isResultPending` と `isCIPending`)。ぶつかる 1 つだけでなく、その型の述語をそろえて付ける。
- Go のゼロ値(`branch.Name{}`、`fspath.Abs{}`、`settings.Locations{}`)は `zero<型名>` の定数にする(`branch.zeroName`、`fspath.zeroAbs`、`settings.zeroLocations`)。

### エラー

- `errors.ts` の `DomainError` の子の `ValidationError`・`NotFoundError`・`ConflictError` だけを使う。新しい種類を足さない。
- `message` は Go の `err.Error()` と同じ文字列にする。Go の `fmt.Errorf("%w: 詳細", domain.ErrValidation)` は `new ValidationError("詳細")` で、`message` は `"入力が正しくありません: 詳細"`。元のエラーは `{ cause }` で持つ。
- Go の `%q` は `errors.ts` の `quote(s)` にする(Go の `strconv.Quote` と同じ規則)。`JSON.stringify` は `\x7f` を `\u007f` にするなど Go とずれるので使わない。
- Go で `(T, error)` を返す関数は、TS では `T` を返し、失敗は投げる。Go の `errors.Is(err, domain.ErrValidation)` は `instanceof ValidationError`。
- `id.ts` の `parseUUID` は形が違えば素の `Error` を投げる。文を決めるのは呼ぶ側のパッケージで、捕まえて `new ValidationError("タスクの ID \"…\" が正しくありません", { cause })` のように投げ直す。`parseUUID` は Go の `uuid.Parse` と同じ書き方(36 文字、`urn:uuid:` 付き、`{}` で囲む、32 文字の 16 進。大文字も可)を受け付け、正規の小文字の 36 文字を返す。

### 不在

- `undefined` と `null` で「無い」を返さない(CLAUDE.md の原則 2 の読み替え)。見つからないときは `NotFoundError` を投げる。
- Go のゼロ値と `IsZero()` を持つ値オブジェクトは、TS でも空の値(`zero<型名>`)と `isZero()` を持たせる。
- Go の comma-ok の `(T, bool)` は `maybe.ts` の `Maybe<T>`(`{ ok: true; value: T } | { ok: false }`)を返す。`Maybe` に当たる型をほかに作らない。

### 値オブジェクト

- TS の `private readonly value: string` を持つクラスにする。private のメンバーを持つクラスは TS で名目的になり、`task.ID` と `agent.ID` を取り違えない。ES の private(`#value`)は使わない。bun の `toEqual` が `#` のフィールドを見ず、違う値でも等しいと判定するため、値オブジェクトを含む集約を `toEqual` で比べると値オブジェクトの部分が黙って素通りする。
- コンストラクタは `private` にし、生成は `newXxx` / `parseXxx` と `zeroXxx` だけにする。モジュールの関数から作るため、クラスの前に `let create: (value: string) => Xxx;` を置き、クラスの `static { create = (v) => new Xxx(v); }` で受け取る(`fspath.ts`、`branch.ts`)。
- 比べるときは `equals(other)`。`===` で比べない。Go で `map` のキーにしているところは、`toString()` をキーにした `Map` にする。
- テストでは値オブジェクトも集約も `toEqual` で比べてよい(TS の private は実行時にはふつうのフィールドなので中身が比べられる)。本体のコードでは `equals` で比べる。

### 集約と更新

- Go でメソッドを持つ struct はクラスにし、フィールドは公開の `readonly`、コンストラクタはフィールドの組を 1 つのオブジェクトで受ける(`new settings.Settings({ locations })`、`new command.Command({ name, description, argumentHint })`)。メソッドの無い struct は `readonly` のフィールドの `type` にする(`settings.Locations`)。
- 配列は `readonly T[]` で持ち、`readonly T[]` で返す。更新のメソッドは新しい値を返し、元を変えない(Go の値レシーバと `slices.Clone` に当たる)。

### 区分

- `type Status = "stopped" | "starting" | ...` の文字列の union と、その定数(`statusStopped`)、述語の関数(`isWaiting(s)`)を同じモジュールに置く。モジュールの外で `===` で比べない。呼び出し元の無い述語も消さない([go-domain](go-domain.md) の区分の決まりと同じ)。
- `parseXxx(raw)` は、Go に `ParseXxx` があるものだけ作る(`agent.parseStatus`、`timeline.parseKind`)。Go に無い区分(`outcome.State` など)に足さない。
- Go のゼロ値の `""` の扱いは 2 通りにする。`""` が区分の値の 1 つとして意味を持つもの(`repo.Problem` の `problemNone` =「選べる」)は、union に `""` を入れて定数を置く。`""` が「この項目では使わない」だけのもの(`timeline.Event` の `role` や `outcome`、`timeline.Item` の `permission`)は union に入れず、フィールドの型を `Role | ""` にし、述語も `Role | ""` を受ける(`isUser(r: Role | "")`)。

### 文字数

- Go が rune で数えるところ(`utf8.RuneCountInString`、`[]rune`、`for _, r := range s`)は、コードポイントで数える(`[...s].length`、`for (const r of s)`)。`s.length`(UTF-16 の単位)で数えない。
- Go の `strings` と `unicode` に当たる補助は `strings.ts` に 1 つずつ置く(`isSpace`・`trimSpace`・`toLower`・`equalFold`・`compare`)。どれも Go と同じ結果になるように書き、İ(U+0130)・ı(U+0131)・K(U+212A)・ſ(U+017F)・U+0085・U+FEFF のように JS とずれやすい文字のテストを `strings.test.ts` に置く(期待する値は実際の Go で出したもの)。同じ補助を各パッケージに書き直さない。
- JS の `trim` / `toLowerCase` / `sort`(比べる関数なし)/ `localeCompare` を、Go と同じ結果が要るところで使わない。`trim` は U+FEFF を落として U+0085 を残し、`toLowerCase` は İ を 2 文字にして語末の Σ を ς にし、`sort` と `<` は UTF-16 の単位で比べ、`localeCompare` は言語の設定で変わる。app と infra も Go の `strings.ToLower` などに当たるところはこれを使う(ASCII だけと決まっているところは JS のままでよい)。

### 時刻と JSON

- 値オブジェクトと集約は TS の private のフィールドを持つクラスなので、`JSON.stringify` に渡しても Go の JSON と同じ形にならない。domain の外(app・infra・画面へのバインディング)で JSON にするときは、`toString()` やフィールドで素の値に詰め替える。domain に `toJSON` を足さない。

- 時刻は `Date`、`time.Duration` はミリ秒の `number`。
- `json.RawMessage` は JSON として読んだ値の `unknown`。Go のテストが JSON の文字列で比べているところは `toEqual` で比べる。
- ID の採番は `id.ts` の `newUUIDv7(now?)`、採番の時刻は `uuidV7Time`(ミリ秒まで)。乱数は `globalThis.crypto.getRandomValues`。

### パス

- `fspath.isAbs` は Go の `filepath.IsAbs` に合わせる。Windows では node の `isAbsolute` が `\a` や `/c/Users` のようにボリュームの無いものも絶対パスにするが、Go はドライブ文字(`C:\`)か UNC(`\\srv\share`)で始まらないものを拒むので、それに合わせる。判定は `isAbs(raw, path.win32)` のように `node:path` の実装を渡して Mac でも確かめる。

### 依存の境界

- domain の本体(`.test.ts` 以外)は `backend/src/domain/` の中だけを import する。例外は `fspath/fspath.ts` の `node:path`(Go の `path/filepath` に当たる)だけ。
- npm の依存を足さない。Bun と Electrobun に固有の API(`Bun`、`bun:*`)と `process` は本体で使わない(テストでは使ってよい)。`globalThis` を経て使ってよいのは `globalThis.crypto` だけ。
- `boundary.test.ts` がこれを確かめる(`Bun` と `process` は `Bun.x` の形に限らず名前そのものを探す)。検査の正規表現を変えたら、同じファイルの見本のテストで拾うべきものを全部拾うことを確かめる。例外を足すときは、その表を直す前にユーザに確かめる。

### テスト

- Go の `func TestXxx` 1 つを `describe("TestXxx", ...)` にし、`t.Run` と表の行をそれぞれ `test(...)` にする(表の行に名前が無ければ入力の値を `quote` したものを、`t.Run` の無い関数は `Test` を除いた名前を `test` の名前にする)。入力と期待する値は Go のテストのまま写す。
- Go に無いテストは `describe("TestXxx")` の中か、`Test` で始まらない名前の `describe`(`describe("Review Focus", ...)`、`describe("quote", ...)`)に置く。`describe("Test...")` の数が Go のテスト関数の数と合うようにする。
- エラーを投げるテストは、少なくとも 1 つは `message` まで比べる。
- パッケージの中のテストで共有する補助(Go では同じ `_test` パッケージの各ファイルに散っているもの)は、`<pkg>/helpers.test.ts` に置く(`task/helpers.test.ts`)。テストは置かない。`.test.ts` にするのは、本体とみなされて境界テストにかからないようにするため(`fspathtest` のように domain の外を import する)。

## Why

- Go と並べて読めるように、置き場所と名前を Go にそろえる。移している間は両方を見比べて直すため。
- 画面に出るエラーの文は Go と同じでないと、移した後に利用者から見て変わってしまう。`%q` を `JSON.stringify` で代えると制御文字の書き方がずれる。
- TS の型は構造的なので、private のメンバーが無いと同じ形の別の値オブジェクトを取り違える。`#` ではなく TS の private にするのは、テストの `toEqual` で中身まで比べられるようにするため。
- `s.length` は UTF-16 の単位なので、絵文字で Go の rune の数と 1 ずれる。
- domain が外に依存すると、domain の規則が外の都合で変わる。テストで落とせば、気付かずに依存することがない。

## How to apply

✅ `throw new ValidationError(\`ブランチ名 ${quote(raw)} は使えません（${reason}）\`)` / `a.equals(b)` / `new Map([[a.toString(), v]])` / `[...name].length` / `branch.zeroName.isZero()`
❌ `throw new Error("…")`(`parseUUID` 以外) / `JSON.stringify(raw)` をエラーの文に使う / `a === b` で値オブジェクトを比べる / `name.length` で文字数を数える / `return undefined` で不在を表す / domain の本体で `Bun.spawnSync` を呼ぶ

## 関連

- rule: [go-domain](go-domain.md) / [error-handling](error-handling.md) / [testing](testing.md)
- 実装計画: [docs/superpowers/plans/2026-12-24-ts-rewrite-2-domain.md](../../docs/superpowers/plans/2026-12-24-ts-rewrite-2-domain.md)
