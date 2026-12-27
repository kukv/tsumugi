# モデルとエフォートの選択、ファイルの添付 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 入力欄でタスクのモデルとエフォートを選べ、画像とファイルを付け外しして送れるようにする。

**Architecture:** 選択は `task.Task` が持ち、起動の指定と、手が空いているプロセスへの `applyFlagSettings` で効かせる。添付は付けたときにアプリの置き場所へコピーし、記録には置き場所などの情報だけを持たせ、送るときに infra がパスの文と画像のブロックにする。

**Tech Stack:** Bun、Claude Agent SDK 0.3.358、React 18、TanStack Query、Electrobun 2.0.8

**Spec:** `docs/superpowers/specs/2026-12-27-model-effort-attachments-design.md`

## Global Constraints

- 層の向き、値オブジェクト、`NotFoundError` での不在、文言は `.claude/rules/` に従う。
- 前の版の `state.json` と記録をそのまま読める。空の項目は書かない。
- 添付は 1 回に 10 個、1 個 20MB（20 × 1024 × 1024 バイト）まで。
- 画像をそのまま渡すのは、PNG・JPEG・GIF・WebP で、base64 が 5 × 1024 × 1024 文字まで、縦横とも 8000 ピクセルまで。
- `~/.claude/` とリポジトリには何も書かない。

## Review Focus

- 作業中にモデルを変えて送る: 今の返事は変わらず、手が空いてから効く（Task 2）。
- 「既定」に戻す: セッションを再開し、溜まった文も新しい文も失わない（Task 2）。
- `../` や Windows で使えない文字を含む名前のファイル: 置き場所の外に書かない（Task 3）。
- 拡張子と中身が違う画像: 中身で種類を決める（Task 3）。
- 送信に失敗したとき、添付が残って同じまま送り直せる（Task 5）。

### Task 1: モデルの選択を持って保存する

**Files:** Create `backend/src/domain/model/model.ts`・`model.test.ts`、`backend/src/infra/filestore/models.ts`・`models.test.ts`。Modify `domain/task/task.ts`、`infra/filestore/{task,store}.ts`、`app/task/service.ts` と各テスト。

**Interfaces（Produces）:**
- `model.ID`（`newID`・`parseID`・`zeroID`、`isZero`・`equals`）、`type Effort = "" | "low" | "medium" | "high" | "xhigh" | "max"`、`parseEffort(raw)`
- `class Model { id; name; efforts }`、`class Choice { model; effort; equals(); resets(next) }`、`defaultChoice`
- `options(list): readonly Model[]`（先頭に「既定」、`default` の行を除く）、`fit(choice, list): Choice`
- `Task.choice`、`Task.choose(c): Task`、`TaskService.chooseModel(id, choice)`
- `ModelStore { last(); saveLast(list) }`

- [ ] 失敗するテスト: 空白や先頭が `-` の ID を断る／`options` の並び／`fit` が対応しない段階を `""` に戻し、知らないモデルでは変えない／`resets` が値から既定に戻るときだけ真／選択の保存と、無い行を既定として読むこと／`chooseModel` が保存のあとに `TaskChanged` を出すこと
- [ ] 落ちるのを見て実装し、通るのを見てコミットする

### Task 2: 選択を claude に効かせる

**Files:** Modify `app/session/{cli,manager,repository}.ts`、`app/session/sessiontest/fake.ts`、`infra/agent/claude/{adapter,options,process,protocol}.ts`、`main/{spec,compose}.ts` と各テスト。

**Interfaces（Produces）:**
- `StartOptions.choice: model.Choice`（`model: string` を置き換える）
- `Process.models(): Promise<Maybe<Model[]>>`、`Process.applyChoice(c): Promise<void>`（断られたら `ConflictError`）
- `Adapter.catalog(opts, signal): Promise<Maybe<Catalog>>`（`commands` を置き換える。`Catalog = { commands; models }`）
- `Manager.models()`（最後に取れた一覧の `options`）

- [ ] 失敗するテスト: `sdkOptions` の `model`・`effort`／手が空いていれば送る前に `applyChoice` を 1 回だけ呼ぶ／作業中は呼ばず、次に空いたときに呼ぶ／既定に戻すと止めて `resume` 付きで起動し直す／断られたら文を送らず記録もしない
- [ ] 落ちるのを見て実装し、通るのを見てコミットする

### Task 3: 添付を置き、記録して渡す

**Files:** Create `domain/attachment/attachment.ts`・テスト、`infra/attachments/{attachments,image}.ts`・テスト、`app/attachment/service.ts`・テスト。Modify `domain/timeline/{event,item,digest}.ts`、`infra/filestore/timeline.ts`、`app/session/{manager,recover,cli}.ts`、`app/orchestration/service.ts`、`app/task/service.ts`、`infra/agent/claude/{options,process}.ts`、`main/{spec,compose}.ts` と各テスト。

**Interfaces（Produces）:**
- `attachment.ID`、`Name`（`newName` が使えない文字を落とす）、`class Attachment { id; name; path; size; media; inline; isImage() }`、`maxCount`、`maxSize`、`canInline(size, width, height)`
- `Store { save(agent, name, data); find(agent, id); read(agent, id); remove(agent, id); delete(agent); dir(agent) }`
- `Event.attachments`、`Event.body()`（本文と添付の一覧。`prompt()` と `recap` が使う）、`Item.attachments`
- `Manager.send(id, text, attachments, signal)`、`Process.sendUser(text, images)`、`StartOptions.readable: readonly fspath.Abs[]`

- [ ] 失敗するテスト: 名前の扱い／画像の種類と縦横の読み取り／保存・検索・削除と、無いときの `NotFoundError`／記録の読み書き／`body()` の形／画像のブロック／`Read` の規則／リードへの知らせに名前だけが入る／タスクを閉じると消える
- [ ] 落ちるのを見て実装し、通るのを見てコミットする

### Task 4: 画面との契約

**Files:** Modify `backend/src/rpc/{schema,views}.ts`、`main/{rpc,service,views}.ts` と各テスト、`frontend/src/api/{client,electrobun}.ts`、`frontend/src/testing/{fakeApi,samples}.ts`。

**Interfaces（Produces）:**
- 要求: `models`、`setModel({ taskId, model, effort })`、`addAttachment({ agentId, name, data })`、`removeAttachment({ agentId, attachmentId })`、`attachmentData({ agentId, attachmentId })`、`send({ agentId, text, attachments })`
- `ModelView { id; name; efforts }`、`AttachmentView { id; name; size; image }`、`AttachmentDataView { media; data }`、`TaskView.model`・`effort`、`ItemView.attachments`

- [ ] 受け渡しのテストを書き、落ちるのを見て実装し、通るのを見てコミットする

### Task 5: 入力欄と会話

**Files:** Create `features/conversation/{ModelPicker,AttachmentList}.tsx` と Story・テスト。Modify `Composer.tsx`、`ConversationPane.tsx`、`drafts.ts`、`app/Shell.tsx` と各テスト、`docs/design.md`。

- [ ] 失敗するテスト: モデルとエフォートを選ぶと `setModel` を呼ぶ／対応しないモデルでエフォートを出さない／選択・貼り付け・ドロップで付く／× で外れて `removeAttachment` を呼ぶ／添付だけで送れる／送信に失敗しても残る／大きすぎるものと 11 個目を断る／文字付きの貼り付けは文字のまま／会話に添付が出る
- [ ] 落ちるのを見て実装し、通るのを見て `docs/design.md` を直し、コミットする

### Task 6: 仕上げ

- [ ] 両方のテスト、lint、整形、型検査を流し、差分の全体を見直して PR を作る
- [ ] 実機で確かめることを PR に書く: ファイルの選択、貼り付け、ドロップ、20MB の受け渡し、既定に戻したあとのモデル
