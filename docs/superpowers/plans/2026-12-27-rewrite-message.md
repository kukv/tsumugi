# 発言の書き直し 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 利用者が自分の発言を鉛筆から書き直して送ると、その発言の直前までの記憶でやり直しになる。

**Architecture:** 記録は足すだけにし、「書き直し」の記録を 1 件足す。何が残り、どこから再開し、何を送り直すかは、記録の並びだけから domain の関数で決める。`session.Manager` は止める → 途中から再開する → 記録する → 送る、の順に流すだけにする。

**Tech Stack:** TypeScript、Bun、Claude Agent SDK 0.3.358(`resume` + `resumeSessionAt`)、React、TanStack Query

**Spec:** `docs/superpowers/specs/2026-12-27-rewrite-message-design.md`

## Global Constraints

- 消えたやり取りをエージェントに思い出させない。画面に残る発言を忘れさせない(二重に届くのは許す)。
- `forkSession` と `resumeDropsTurn` は使わない。
- `parent_tool_use_id` がある SDK のメッセージの uuid は、戻り先にしない。
- 案内の文: `以降のやり取りは取り消されます。変更済みのファイルは元に戻りません。`
- リードへの写しの頭: `（前の発言を書き直しました）`。承認を戻したときは `この前に届いた spec の承認の依頼は取り下げです。` も足す。
- `task.Service` の mu を、`session.Manager` の op の中で取らない(タスクを閉じる処理が逆の順で取るので、止め合う)。承認を戻すのは `Manager.updateAgent` で行う。
- `.claude/rules/*.md` に従う。

## Review Focus

- 書き直しの途中でアプリが落ちた: 次に送ったとき、消したやり取りを思い出さず、画面に残る発言が届く(Task 1、Task 3)。
- 続けて 2 通送り、2 通目を書き直した: 1 通目も届いている(Task 1、Task 3)。
- 許可確認を待っている最中に書き直した: 確認は無効になり、対応待ちの件数から外れる(Task 3)。
- リードの会話で、書き直した発言より後に報告が届いていた: 報告の中身が知らせに入る(Task 3)。
- 書きかけの間に時系列が更新された: 入力欄の文が消えない(Task 5)。

## 前提

試作(`backend/scripts/claude-rewind-spike.ts`)で、途中からの再開と、書き直しを重ねることができると確かめた(2026-12-27)。結果は設計書の「試作で確かめたこと」にある。

### Task 1: 記録の並びから決める規則(domain)

**Files:**
- Create: `backend/src/domain/timeline/rewrite.ts`、`rewrite.test.ts`
- Modify: `backend/src/domain/timeline/{event,item,digest,timeline}.ts`、`backend/src/infra/filestore/timeline.ts` と、それぞれのテスト

**Interfaces(Produces):**
- `Kind` に `"rewrite"`(`kindRewrite`、`isRewrite`)。
- `Event` に `messageID: string`(user の発言はアプリの ID、assistant の発言・tool_use・tool_result は SDK の uuid、rewrite は書き直した発言の ID。無ければ `""`)と `resumeAt: string`(rewrite の戻り先。`""` は新しいセッション)。保存の項目名は `messageId` と `resumeAt` で、空なら書かない。
- `current(events: readonly Event[]): readonly Event[]` — 記録の順に、書き直した発言から rewrite の記録までを除く。
- `rewritable(events: readonly Event[], session: string): ReadonlyMap<string, string>` — 書き直せる発言の ID → 戻り先。`events` は保存したままの並び、`session` は今のセッション ID(無ければ `""`)。1 回の走査で求める(時系列は記録が届くたびに組み直すため)。
- `type Resumption = { readonly resumeAt: string; readonly dropped: readonly Event[]; readonly resend: readonly Event[] }`
- `resumption(events: readonly Event[]): Maybe<Resumption>` — 最後の rewrite がまだ済んでいないときだけ ok。済んだとみなすのは、その後に、messageID のある assistant の発言・tool_use・tool_result か、始め直しの知らせ(`fromAppToUser` の発言)があるとき。`dropped` は最後の rewrite で消えた分、`resend` は `current(events)` の user の発言のうち、`resumeAt` までに読まれたと言い切れないもの(`fromAppToUser` を除く)。
- `received(events: readonly Event[]): string` — ほかの相手(from が空でなく、`fromApp`・`fromAppToUser` でもない user の発言)から届いた文の要約。長さの上限は `recap` と同じ。1 件も無ければ `""`。
- `build` と `buildLead` は省ける 3 つ目の引数 `rewritable: ReadonlySet<string>` を受け、`Item` に `messageID: string` と `rewritable: boolean` を持たせる。

「読まれたと言い切れる」の決まりは設計書の「守ること」に従う: 発言 → (tool_result か turn_end) → (assistant の発言か tool_use。戻り先を含む)が、戻り先までにこの順で並ぶこと。ただし、どのターンも動いていないとき(記録の先頭か turn_end の後)に送った最初の発言は、そのあとに戻り先までの assistant の発言か tool_use があれば読まれている。

- [ ] **Step 1: 失敗するテストを書く**(`rewrite.test.ts`)。記録の並びと期待を次のとおり確かめる。`U1` は利用者の発言、`A1` は応答、`T1`/`R1` は道具の呼び出しと結果、`S1` はセッションの始まり、`E` は turn_end、`W(U2→A1)` は rewrite。

| 記録 | 確かめること |
|---|---|
| `U1 S1 A1 E U2 A2 E` | `rewritable(…, S1)` は `U1→""`、`U2→A1` |
| `U1 S1 A1 E U2 A2 E W(U2→A1)` | `current` は `U1 S1 A1 E`。`resumption` は resumeAt `A1`、dropped `U2 A2 E`、resend `[]` |
| 上に `U3` を足す | `resumption` は ok のままで、resend `[U3]` |
| さらに `S1` を足す | `resumption` は ok のまま(始まりだけでは済まない) |
| さらに `A3` を足す | `resumption` は ok が false。`rewritable` は `U3→A1` を含む |
| `U1 S1 A1 E U2 U3 W(U3→A1)` | resend は `[U2]` |
| `U1 S1 T1 U2 R1 U3 W(U3→R1)` | resend は `[U2]` |
| `U1 S1 T1 U2 R1 A1 E U3 W(U3→A1)` | resend は `[]` |
| `U1 U2`(応答なし) | `rewritable(…, "")` は両方とも `""`。`U2` を書き直すと resend は `[U1]` |
| `U1 S1 A1 E 始め直しの知らせ U2 S2 A2 E U3` | `rewritable(…, S2)` に `U2` は無く、`U3→A2` はある |
| ID の無い `U0`、`U0 S1 A0(ID 無し) E U1` | どちらも `rewritable` に無い |
| lead からの発言、宛先つきの写し | `rewritable` に無い |
| 書き直しを 2 回(後の方が前の発言を対象にする) | `current` は両方を除き、`dropped` は 2 回目で消えた分だけ |

- [ ] **Step 2: 落ちることを見る** — `cd backend && bun test src/domain/timeline`。Expected: FAIL
- [ ] **Step 3: 上のシグネチャどおりに実装する。** `digest` と `recap` は中で `current` を通す。`build` と `buildLead` も同じ。
- [ ] **Step 4: 保存の往復のテストを足して実装する** — `messageId` と `resumeAt` が往復し、無い古い行は `""` で読める。
- [ ] **Step 5: 通ることを見てコミットする** — `cd backend && bun test src/domain src/infra/filestore`。Expected: PASS。`feat: 発言の書き直しの規則を足す`

### Task 2: SDK との境界

**Files:** Modify: `backend/src/app/session/cli.ts`、`backend/src/infra/agent/claude/{options,process,protocol}.ts`、`backend/src/app/session/sessiontest/fake.ts`、`backend/src/main/spec.ts` と、それぞれのテスト

**Interfaces(Produces):**
- `StartOptions.resumeAt: string`(`""` なら付けない)。
- `Process.sendUser(text: string, messageID: string): Promise<void>`(`""` なら uuid を付けない)。
- `eventsOf` が返す assistant の発言・tool_use・tool_result の `messageID`。

- [ ] **Step 1: 失敗するテストを書く**
  - `sdkOptions`: `resume` と `resumeAt` があれば `resumeSessionAt` が入り、`forkSession` と `resumeDropsTurn` は無い。`resume` が空なら `resumeSessionAt` も入らない。
  - `sendUser("x", id)`: 流す `SDKUserMessage` の `uuid` が `id`。`""` なら `uuid` の項目が無い。
  - `eventsOf`: `uuid` が `messageID` に入る。`parent_tool_use_id` があれば `""`。
  - `eventsOf`: `errors` に `No message found with message.uuid of: …` を含む result は `kindSessionLost` になる。
- [ ] **Step 2: 落ちることを見て、実装し、通す** — `cd backend && bun test src/infra/agent src/main`。Expected: PASS
- [ ] **Step 3: コミットする** — `feat: 途中からの再開と発言の ID を claude に渡す`

### Task 3: 書き直しの流れ(session.Manager)

**Files:**
- Create: `backend/src/app/session/rewrite.ts`(流れの本体と知らせの文。`recover.ts` と同じ分け方)、`rewrite.test.ts`
- Modify: `backend/src/app/session/{manager,recover,repository}.ts`、`sessiontest/fake.ts`、`backend/src/infra/filestore/outbox.ts`、`backend/src/domain/agent/agent.ts`、`backend/src/main/compose.ts`

**Interfaces:**
- Consumes: Task 1 の `current`・`rewritable`・`resumption`・`received`、Task 2 の `resumeAt` と `sendUser`。
- Produces: `Manager.rewrite(id: agent.ID, input: RewriteInput, signal?: AbortSignal): Promise<Rewritten>`
  - `type RewriteInput = { readonly messageID: string; readonly text: string; readonly review: boolean }`
  - `type Rewritten = { readonly withdrawn: boolean }`(承認待ちに戻したか)
- Produces: `Deps.newMessageID: () => string`(compose では `crypto.randomUUID`)、`Outbox.replace(id: agent.ID, evs: readonly timeline.Event[], signal?: AbortSignal): Promise<void>`、`Agent.withApproval(a: Approval): Agent`

流れ(op の中):
1. 閉じている途中なら `ConflictError`。`rewritable` に無ければ `ConflictError("この発言は編集できません")`。
2. `review` が真で、対象がエージェントで、消える範囲に `mcp__tsumugi__ws_spec` の tool_use があれば、承認を戻すと決める。
3. 止める。戻り先(と、戻すなら承認待ちにした agent)で組んだ指定で起動する。起動を失敗したら、記録も承認も溜め置きも変えずに投げる。
4. rewrite を記録する。承認を戻すなら保存する。溜め置きから利用者自身の未達(from も to も空)のうち消えた分を外し、ほかの相手の未達で消えた分は同じ中身で記録し直す。
5. 知らせ(要るときだけ)→ `resend`(溜め置きにあるものは除く)→ 溜め置き → 新しい発言、の順に送る。知らせは記録しない。新しい発言は送る前に、新しい ID で記録する。

ふつうの起動(`send`・`deliver`)でも、`resumption` が ok なら同じ戻り先で起動し、知らせと `resend` を溜め置きより先に送る。`requeueLost` のあとは、始め直しの知らせが記録されるので ok にならない。

- [ ] **Step 1: 失敗するテストを書く**(偽の Adapter と Process で)
  1. ふつうの書き直し: 起動の指定の `resumeAt` が戻り先、送った文が新しい文だけ、`timeline` の項目に古い発言が無く新しい発言がある。
  2. 最初の発言の書き直し: `resume` が空で起動する。
  3. 作業中で許可確認を待っているとき: 止めてから起動し、確認が無くなる。
  4. 起動を失敗: 投げ、記録・承認・溜め置きが元のまま。もう一度書き直せる。
  5. 起動の後で落ちた(記録に rewrite と新しい発言だけがある Manager を作り直す): `send` すると、同じ `resumeAt` で起動し、残っていた発言 → 新しい発言の順に届く。
  6. 続けて送った 2 通の 2 通目の書き直し: 1 通目 → 新しい文の順に届き、記録に 1 通目は増えない。
  7. 消えた範囲に tool_use があれば知らせが最初に届き、無くて届いた文も無ければ知らせは無い。
  8. リードの知らせに、今のエージェントの名前・リポ・ブランチ・状態と、消えた範囲で届いた報告の本文が入る。溜め置きにある報告は知らせに入らず、あとで届き、画面に残る。
  9. 利用者自身の未達は届かない。
  10. `ws_spec` が消えた範囲にあり `review` が真: 承認待ちになり `withdrawn` が真。`review` が偽、または `ws_spec` が範囲の前: 変わらず偽。
  11. 戻り先が使えなかった(session_lost が届く): 消えた発言を含まない要約と、新しい文が、新しいセッションに届く。
  12. 書き直せない ID: `ConflictError` の文を丸ごと比べ、プロセスを止めていない。
  13. `rewrite` と `send` を並べて呼ぶと、1 つずつ終わる。
- [ ] **Step 2: 落ちることを見て、実装し、通す** — `cd backend && bun test src/app src/infra/filestore src/domain`。Expected: PASS
- [ ] **Step 3: コミットする** — `feat: 発言を書き直して、途中からやり直せるようにする`

知らせの文(状況に合わせて要る段落だけを並べる):

```
利用者が前の発言を書き直したので、その発言より後のやり取りは取り消されました。
その間に変えたファイル、コミット、PR は元に戻っていません。今のファイルと git の状態を見て確かめてください。

## 今いるエージェント（もう一度作らないでください）
- <名前>（リポ <リポ>、ブランチ <ブランチ>、<状態>）

## その間に届いていた文
<received の文>

これには返事をせず、このあとに届くメッセージに答えてください。
```

### Task 4: リードへの写しと RPC

**Files:** Modify: `backend/src/app/orchestration/service.ts` と `orchestrationtest/fake.ts`、`backend/src/rpc/{schema,views}.ts`、`backend/src/main/{service,rpc,views,compose}.ts`、`frontend/src/api/{client,electrobun}.ts`、`frontend/src/testing/{fakeApi,samples}.ts` と、それぞれのテスト

**Interfaces(Produces):**
- `orchestration.Service.rewriteFromUser(id: agent.ID, messageID: string, text: string, signal?: AbortSignal): Promise<void>`
- `orchestration.Deps.reviews: { required(t: task.Task, signal?: AbortSignal): Promise<boolean> }`(ワークスペースの `specReview`)
- RPC `rewrite: Request<{ agentId: string; messageId: string; text: string }, void>`、画面の `Api.rewrite(agentId: string, messageId: string, text: string): Promise<void>`
- `ItemView` に `messageId: string` と `rewritable: boolean`

- [ ] **Step 1: 失敗するテストを書く**
  - エージェントの会話の書き直し: リードに `（前の発言を書き直しました）\n<新しい文>` が宛先つきの写しで届く。`withdrawn` なら、取り下げの文も入る。
  - リードの会話の書き直し: 写しは届かない。
  - 写しが届かなくても成功する。書き直しが失敗したら写しを送らず、同じエラーを投げる。
  - 空白だけの文: `ValidationError`(`emptyText` の文)で、何も止めない。
  - 画面向けの変換: `messageId` と `rewritable` が入る。
- [ ] **Step 2: 落ちることを見て、実装し、通す** — `cd backend && bun test` と `cd frontend && bunx tsc && bun run test`。Expected: PASS
- [ ] **Step 3: コミットする** — `feat: 発言の書き直しを画面から呼べるようにする`

### Task 5: 画面

**Files:**
- Create: `frontend/src/features/conversation/MessageEditor.tsx`、`.test.tsx`、`.stories.tsx`
- Modify: `frontend/src/ui/Message.tsx`(吹き出しの左に操作を置ける `action?: ReactNode`)、`frontend/src/features/conversation/ConversationPane.tsx` と、それぞれのテストと Story

- [ ] **Step 1: 失敗するテストを書く**
  1. `rewritable` が真の発言にだけ「編集」のボタンがある。
  2. 押すと元の文の入った入力欄にフォーカスが移り、案内の文が出る。
  3. 書き直して Enter で `api.rewrite(agentId, messageId, text)` を 1 回呼び、済んだら入力欄が閉じ、`timeline` と `tree` を取り直す。
  4. Shift+Enter と日本語の変換中の Enter では送らない。Esc とキャンセルで閉じ、呼ばない。変換中の Esc では閉じない。
  5. 空白だけなら送れない。送信中は二重に送れない。
  6. 失敗したら入力欄が開いたままで、理由が `role="alert"` で出る。
  7. 書きかけの間に時系列が増えても、文が残る。
  8. 別の発言の「編集」を押すと、前の入力欄は閉じる。会話を移ると閉じる。下の入力欄の書きかけは変わらない。
- [ ] **Step 2: 落ちることを見て、実装する。** 開いている発言の ID は `Timeline` が 1 つだけ持つ。
- [ ] **Step 3: Story を足す** — 発言に編集のボタンがある、編集中、送信中、失敗。
- [ ] **Step 4: 通ることを見てコミットする** — `cd frontend && bun run test && bun run lint && bun run format:check && bunx tsc && bun run build-storybook`。Expected: すべて PASS。`feat: 自分の発言を鉛筆から書き直せるようにする`

### Task 6: 文書と後始末

- [ ] **Step 1:** `docs/design.md` の時系列、画面、試作で確認したことの節に、設計書の内容と試作の結果を書き足す。
- [ ] **Step 2:** `backend/scripts/claude-rewind-spike.ts` が自分のブランチにあれば消す。
- [ ] **Step 3:** 全体の検査を流し、PR を作る。typecheck と backend の lint は、手元で流せなければ CI で確かめる。
- [ ] **Step 4:** PR の本文に、利用者に頼む実機の確認を書く。
  1. リードの発言を 1 つ書き直し、後のやり取りが消え、書き直す前の話を覚えていて、消えた話は覚えていない。
  2. エージェントの作業中に発言を書き直し、作業が止まってやり直しになる。
  3. 書き直した発言を、もう一度書き直せる。
  4. アプリを終了して開き直しても、消えたやり取りが画面にもエージェントの記憶にも戻らない。
  5. `/compact` のあとで、それより前の発言を書き直せる。
