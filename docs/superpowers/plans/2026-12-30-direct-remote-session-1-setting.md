# 別の PC の tsumugi とつなぐ 1: 設定のオンオフ 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 設定のダイアログで「リモート接続」をオンとオフにでき、その値がアプリを開き直しても残る。オンにしても、まだ何も起きない。

**Architecture:** 値は `state.json` と別の `remote.json` に保存する。オンかどうかの判定は `app/settings` の `Service.remoteEnabled()` だけに置き、画面に返す `SettingsView.remote` もそこから取る。画面は、置き場所と同じ「保存」のボタンで、変えたときだけ `setRemote` を呼ぶ。

**Tech Stack:** TypeScript、Bun(`bun:test`)、zod、React、TanStack Query、Vitest

**Spec:** `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`(「出し方」の 1)

**実行方法:** `superpowers:subagent-driven-development` で進める。Task 1〜3 は、Task ごとに新しいサブエージェントが実装し、別のサブエージェントがレビューしてから、次の Task に進む(並べない)。指摘の直しもサブエージェントがする。最後に、実装していないサブエージェントが差分の全体をレビューする。

## Global Constraints

- 契約: `SettingsView` に `remote: boolean`、要求 `setRemote { on: boolean }`。
- 保存: アプリのデータの置き場所の `remote.json`、中身は `{"enabled":true}` か `{"enabled":false}`。無ければオフ。
- `state.json` など、今ある保存データの形を変えない。`testdata/compat/` の見本も変えない。
- 文言: 見出し「開発中の機能」、チェックボックス「リモート接続」、説明「別の PC の tsumugi とつなぐ機能です。まだ使えません」。初回の設定画面には出さない。
- 通信、鍵、ペアリングと、そのための空の枠を入れない。起動の仕方、ビルドとリリース、依存を変えない。
- リポは public。個人情報、PC 名、手元のパスを書かない。コミットには署名を付ける。

## 計画で決めたこと(設計書に無い、私の判断)

- `remote.json` が壊れているときと読めないときは、保存の層(`infra/filestore`)がほかのファイルと同じく理由を添えて投げ、`Service.remoteEnabled()` がログに残してオフにする。投げたままにすると `settings` の要求ごと失敗し、アプリの最初の画面が開かなくなる。
- `enabled` の無い `{}` はオフとして読み、真偽値でない `enabled` は壊れているとみなす(ほかの保存の形と同じ読み方)。
- 置き場所とリモート接続の両方を変えたら、置き場所、リモート接続の順に保存する。置き場所が失敗したら、そこで止める。リモート接続だけが失敗したときに押し直すと、置き場所ももう一度保存する(同じ値なので結果は変わらない)。
- 置き場所を変えていなければ、置き場所の確かめを待たず、リモート接続だけを保存できる(今の「保存」の条件のまま)。

## Review Focus

1. `remote.json` が壊れているか読めない → 設定もアプリの最初の画面も開き、オフと出る(Task 1 の Service のテスト)。
2. 置き場所のフォルダが今は無い(外付けのディスクなど) → リモート接続だけなら保存できる(Task 3)。
3. 保存に失敗したあと、もう一度押す → 選んだ値が残っていて、保存できれば閉じる(Task 3)。
4. 今オンのものをオフにする → `setRemote(false)` が届く。「オンのときだけ送る」にしない(Task 3)。
5. 壊れた `remote.json` があるときに保存する → 読まずに書き直し、次からは読める(Task 1)。

## 手元で確かめられること

Hutch の devkit の用意がサンドボックスで断られるので、バックエンドの型検査と型を使う lint、E2E は CI で確かめる。`bun test`(`backend/`)、`bun run test`・`bun run lint`・`bun run format:check`・`bunx tsc`(`frontend/`)、`bunx oxfmt --check`(`backend/`)は手元で流す。先にルートで `bun install --frozen-lockfile` を流す。

---

### Task 0: 設計書と計画を置く

**Files:**
- Create: `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`(承認済みの文)
- Create: `docs/superpowers/plans/2026-12-30-direct-remote-session-1-setting.md`(この計画)

- [ ] **Step 1:** ブランチを `origin/main` に早送りしてから、2 つを置く。設計書は承認済みの文のまま変えない。
- [ ] **Step 2:** `git log -1 --format=%G?` で署名が付いたことを確かめられる形で Commit `docs: 別の PC の tsumugi とつなぐ設計書と、1 つ目の計画を足す`。署名できなければ止めて報告する。

### Task 1: リモート接続の値を保存し、判定を 1 か所に置く

**Files:**
- Create: `backend/src/infra/filestore/remote.ts`、`backend/src/infra/filestore/remote.test.ts`
- Modify: `backend/src/infra/filestore/store.ts`(`remote()` と、ファイルを並べたコメント)、`files.ts` と `filestore.ts`(ファイルを並べたコメント)、`compat.test.ts`(ケースを足すだけ)
- Modify: `backend/src/app/settings/repository.ts`、`service.ts`、`service.test.ts`
- Modify: `backend/src/main/compose.ts:202`、`helpers.test.ts`、`service.test.ts:396`、`errors.test.ts:150`(`Deps` に `remote` を渡す)
- Modify: `docs/design.md:155`(保存ファイルの一覧)

**Interfaces(Produces):**
```ts
// app/settings/repository.ts
export interface RemoteRepository {
  // load は保存した値を返す。まだ保存していなければ false。壊れているか読めなければ投げる。
  load(signal?: AbortSignal): Promise<boolean>;
  save(on: boolean, signal?: AbortSignal): Promise<void>;
}
// app/settings/service.ts
export type Deps = { readonly r: Repository; readonly remote: RemoteRepository; readonly d: Dirs; readonly importer: Importer };
Service.remoteEnabled(signal?: AbortSignal): Promise<boolean>;
Service.setRemote(on: boolean, signal?: AbortSignal): Promise<void>;
// infra/filestore/store.ts
Store.remote(): RemoteRepository;
// main/helpers.test.ts(偽物。Task 2 のテストも使う)
export class InMemoryRemote implements RemoteRepository { on = false; }
```

- [ ] **Step 1: 保存のテストを書く**(`remote.test.ts`。補助は `helpers.test.ts` の `open`・`tempDir`・`abs`・`setup`)

```ts
test("オンとオフを保存し、開き直しても読める。無ければオフ", async () => {
  const dir = abs(tempDir());
  expect(await open(dir).remote().load()).toBe(false);
  await open(dir).remote().save(true);
  expect(readFileSync(file(dir), "utf8")).toBe('{"enabled":true}');
  expect(await open(dir).remote().load()).toBe(true);
  await open(dir).remote().save(false);
  expect(await open(dir).remote().load()).toBe(false);
});

test.each(["{", "[]", '{"enabled":"yes"}'])("壊れたファイル %s は理由を添えて投げ、次の保存で書き直す", async (text) => {
  // text を remote.json に書いてから
  const err = await repo.load().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(DomainError);
  expect((err as Error).message).toStartWith("remote.json が壊れています: ");
  await repo.save(true);
  expect(await repo.load()).toBe(true);
});

test.each(["writeFile", "rename"] as const)("%s に失敗したら投げ、前の値が残る", async (op) => {
  // 本物の FileOps で save(true) したあと、op だけが Error("disk full") を投げる FileOps で開いて
  const want = { writeFile: "remote.json を書けません: disk full", rename: "remote.json を置き換えられません: disk full" };
  await expect(failing.remote().save(false)).rejects.toThrow(new Error(want[op]));
  expect(await open(dir).remote().load()).toBe(true);
});
```

`compat.test.ts` に足すケース(今あるケースと見本は変えない):

```ts
test.each(["current", "legacy"] as const)("%s はリモート接続がオフで始まり、オンにしてもほかのファイルは 1 バイトも変わらない", async (name) => {
  const dir = write(fixture(name));
  const before = filesIn(dir);
  const remote = open(abs(dir)).remote();
  expect(await remote.load()).toBe(false);
  await remote.save(true);
  expect(filesIn(dir)).toEqual({ ...before, "remote.json": '{"enabled":true}' });
});
```

- [ ] **Step 2:** `cd backend && bun test src/infra/filestore` → 足したテストだけが、`remote` が関数でないという理由で FAIL。
- [ ] **Step 3: `RemoteRepository` を `infra/filestore/remote.ts` に書く**(`models.ts` と同じ形。行は `schema.row({ enabled: schema.flag })`、読み書きは `store.locked`、書き込みは `replaceFile`)。`app/settings/repository.ts` に境界の型、`Store` に `remote()` を足す。
- [ ] **Step 4:** もう一度流して PASS。
- [ ] **Step 5: Service のテストを書く**(`app/settings/service.test.ts`)

```ts
describe("remoteEnabled", () => {
  test("保存した値を返す", …);            // setRemote(true) のあと true、setRemote(false) のあと false
  test("読めなければ、ログに残してオフにする", async () => {
    // load が Error("remote.json が壊れています: x") で reject する偽物。console.warn を spyOn して、finally で戻す
    expect(await service.remoteEnabled()).toBe(false);
    expect(warn).toHaveBeenCalledWith("リモート接続の設定を読めないので、オフにします", { err: "remote.json が壊れています: x" });
  });
});
test("setRemote は保存の失敗をそのまま投げる", …); // rejects.toBe(fail)
```

- [ ] **Step 6:** `cd backend && bun test src/app/settings` → FAIL(`remoteEnabled` が無い)。
- [ ] **Step 7:** `remoteEnabled` と `setRemote` を書き、`Deps.remote` を `compose.ts`(`store.remote()`)とテストの組み立てに渡す。`bun test`(全部)→ PASS。
- [ ] **Step 8:** `docs/design.md` の保存ファイルの一覧(`contexts/*.json` の後ろ)に「リモート接続のオンオフの `remote.json`」を足す。
- [ ] **Step 9:** Commit `feat: リモート接続のオンオフを remote.json に保存する`。

### Task 2: 契約に足し、画面とバックエンドを結ぶ

**Files:**
- Modify: `backend/src/rpc/views.ts:231-238`、`backend/src/rpc/schema.ts`(`saveLocations` の次)
- Modify: `backend/src/main/service.ts`(`settings`、`setRemote`)、`backend/src/main/rpc.ts`
- Modify: `frontend/src/api/client.ts`、`frontend/src/api/electrobun.ts`、`frontend/src/testing/fakeApi.ts`、`frontend/src/testing/samples.ts`
- Test: `backend/src/main/rpc.test.ts`、`backend/src/main/service.test.ts`、`frontend/src/api/electrobun.test.ts`

**Interfaces:**
- Consumes: Task 1 の `Service.remoteEnabled()`・`Service.setRemote(on)`・`InMemoryRemote`
- Produces: `SettingsView.remote: boolean`、`setRemote: Request<{ on: boolean }, void>`、画面の `Api.setRemote(on: boolean): Promise<void>`、`sampleSettings.remote === false`

- [ ] **Step 1: テストを先に変える**
  - `rpc.test.ts` の表: `setRemote: { params: { on: true }, args: [true] }`
  - `electrobun.test.ts` の表: `setRemote: { args: [true], params: { on: true }, value: undefined }`。`settings` の値に `remote: true`
  - `service.test.ts` の `ServiceSettings`: 期待する値に `remote: false`
  - `service.test.ts` に足す: `setRemote(true)` のあと `(await e.s.settings()).remote` が `true`、`setRemote(false)` のあと `false`
- [ ] **Step 2:** `cd backend && bun test src/main`、`cd frontend && bun run test src/api` → 足した所だけが FAIL。
- [ ] **Step 3:** `rpc/views.ts` → `rpc/schema.ts` → `main` → 画面の順に足す。`remote` の説明は `SettingsView` のコメントに「remote は別の PC の tsumugi とつなぐ機能(開発中)がオンか」と書く。`main/service.ts` の `settings()` は `remoteEnabled()` の値をそのまま入れる。
- [ ] **Step 4:** `cd backend && bun test`、`cd frontend && bun run test && bunx tsc && bun run lint` → PASS。
- [ ] **Step 5:** Commit `feat: リモート接続のオンオフを画面との契約に足す`。

### Task 3: 設定のダイアログに出す

**Files:**
- Modify: `frontend/src/features/settings/SettingsDialog.tsx`、`useSettings.ts`、`SettingsDialog.stories.tsx`
- Test: `frontend/src/features/settings/SettingsDialog.test.tsx`
- Modify: `docs/design.md:350`(設定のダイアログ)

**Interfaces:**
- Consumes: Task 2 の `Api.setRemote`・`SettingsView.remote`、今ある `CheckboxGroup`
- Produces: `useSetRemote()`(`useSettings.ts`。成功したら `queryKeys.settings` を無効化し、取り直しを待つ `useMutation`)

- [ ] **Step 1: テストを書く**。どれも、役割と名前で引く(`group`「開発中の機能」、`checkbox`「リモート接続」)。

| テストの名前 | 操作 | 確かめること |
|---|---|---|
| リモート接続を入れて保存すると、リモート接続だけを保存して閉じる | 入れて保存 | `setRemote` が `true` で 1 回、`saveLocations` は 0 回、`onOpenChange(false)` |
| オンのリモート接続を外して保存できる | `remote: true` で開き、外して保存 | `setRemote` が `false` で 1 回 |
| リモート接続を入れてから外して保存しても、保存しない | 入れて、外して、保存 | `setRemote` は 0 回、閉じる |
| 何も変えずに保存すると…(今あるテスト) | 変えずに保存 | `setRemote` も 0 回(確かめを足す) |
| 置き場所の保存に失敗したら、リモート接続は保存しない | 置き場所を 1 つ外し、入れて保存。`saveLocations` が投げる | `setRemote` は 0 回、理由が `alert` に出る、`onOpenChange` は呼ばれない |
| 置き場所とリモート接続を変えたら、置き場所を先に保存する | 両方変えて保存 | 呼ばれた順が `["saveLocations", "setRemote"]` |
| リモート接続の保存に失敗したら理由を出して閉じず、もう一度押せば保存できる | 1 回目の `setRemote` が `ApiError("internal", "予期しないエラーが起きました")` を投げる | 理由が出て閉じず、チェックが入ったまま。2 回目で閉じる |
| 置き場所のフォルダが無くても、リモート接続だけなら保存できる | `checkLocation` が `{ exists: false, repos: 0 }` | 「保存」が押せて、`setRemote` が 1 回 |
| 保存したあとに開き直すと、新しい値が出る | `settings` が保存した値を返す偽物。保存して閉じ、同じキャッシュのまま開き直す | チェックが入っている |

- [ ] **Step 2:** `cd frontend && bun run test src/features/settings` → 足したテストが、チェックボックスが無いという理由で FAIL。
- [ ] **Step 3: 実装する**
  - `LocationsFields` の下に `<CheckboxGroup label="開発中の機能" options={[{ value: "remote", label: "リモート接続", description: "別の PC の tsumugi とつなぐ機能です。まだ使えません" }]} …>` を置く。
  - 変えた値は `useState<boolean | null>(null)` に持ち、`null` のあいだは `settings.data.remote` を出す。保存するのは、`null` でなく、保存されている値と違うときだけ。
  - 保存中(`pending`)は、2 つのどちらかの保存が動いているあいだ。どちらかの欄を変えたら、両方の失敗の表示を消す。理由は 1 つだけ出し、両方あれば置き場所のほうにする。
  - 先頭のコメント「設定(置き場所)」を、リモート接続を含む文に直す。
- [ ] **Step 4:** もう一度流して PASS。`bunx tsc && bun run lint && bun run format:check` も通す。
- [ ] **Step 5:** Story「リモート接続がオン」を足す(`settings` が `{ ...sampleSettings, remote: true }` を返す)。
- [ ] **Step 6:** `docs/design.md` の「設定のダイアログ」の行に「下に「開発中の機能」として「リモート接続」のオンオフを出す（初期値はオフ。まだ何も起きない。初回の設定画面には出さない）。設計は `docs/superpowers/specs/2026-12-29-direct-remote-session-design.md`。」を足す。
- [ ] **Step 7:** Commit `feat: 設定のダイアログでリモート接続をオンとオフにできるようにする`。

### Task 4: 確かめてレビューし、PR を作る

- [ ] **Step 1:** 「手元で確かめられること」のコマンドを全部流し、結果を控える。
- [ ] **Step 2:** `git diff origin/main --stat` に、`package.json`・`bun.lock`・`.github/`・`testdata/`・`mise.toml` が出ないことを確かめる。差分に個人情報と手元のパスが無いことも確かめる。
- [ ] **Step 3:** 実装していないサブエージェントに、設計書、この計画、`git diff origin/main` だけを渡してレビューさせる。直すべき指摘は、サブエージェントがテストを先に足して直す。採らない指摘は理由をリードへの報告に書く。
- [ ] **Step 4:** `git push origin HEAD` で push し、PR を作る。本文は、何ができるようになるかを利用者の言葉で書く。マージはしない。
- [ ] **Step 5:** CI の全部の job が終わるまで待ち、結果をリードに報告する。落ちたら直してから報告する。
