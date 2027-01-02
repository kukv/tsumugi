# 自律開発の判定 段 3: E2E の土台と核の流れ Implementation Plan

**Goal:** 偽の claude に道具(MCP)を呼ばせ、核の流れ 3 本を、本物のアプリで macOS と Windows の両方で毎回確かめる。

**Architecture:** 偽物は、文の中の言葉で決まった動きをする今の形のまま、道具の呼び出しと、落ち方と、前の発言の記憶を足す。シナリオは何を呼ぶかを文で渡すので、偽物はシナリオを知らない。OS で違う強制終了は `e2e/app/` に置く。

**Spec:** `docs/superpowers/specs/2027-01-03-autonomous-dev-gate-design.md` の「E2E に足す流れ」

## Global Constraints

- 製品のコード、`.github/`、`frontend/`、リポジトリの設定を変えない。
- シナリオで OS を見分けない。決まった時間で寝ない。再試行で隠さない。
- 強制終了では、テストが起こしたプロセスだけを止める。
- 製品の不具合が見つかったら、テストを弱めず、リードに知らせる。

### Task 1: 偽の claude

- [ ] `e2e/package.json` に `@anthropic-ai/claude-agent-sdk`(backend と同じ版)を足す
- [ ] `e2e/fakes/claude.test.ts` に、SDK から直接動かすテストを書く(道具と許可の答えを取り違えない、道具の途中の発言は後で読む、再開で前の発言を覚えている、落ちると途中の文が残り SDK がエラーにする)
- [ ] `e2e/fakes/claude.ts` を直す。書く行に SDK の型を付け、答えを `request_id` で受け取り、発言に 1 つずつ答える。`道具 <名前> <JSON>`、`落ちて`、`前の発言` を足す
- [ ] `e2e` のスクリプトで、Playwright の前に `bun test fakes` を流す
- [ ] `.claude/rules/testing.md` で、E2E の偽物だけを「偽物や補助そのもの」の例外にする

### Task 2: 強制終了

- [ ] `e2e/app/` に `app.crash()` を足す。起こした launcher と、その子の bun だけを pid で止め、終わるのを待つ

### Task 3: シナリオ

- [ ] `spawn.spec.ts`: リードが `ws_spawn` でエージェントを作り、画面に増え、`ws_msg` の報告がリードの会話に出て、リードが返事をする
- [ ] `restart.spec.ts`: 返事を待つ途中で強制終了して開き直すと、会話が残り、続きを送れる
- [ ] `crash.spec.ts`: 途中で claude が落ちると、途中の文とエラーが出て、次の送信で同じセッションを再開する

### Task 4: 文書と確かめ

- [ ] `docs/design.md` 7 節の表の行を直す
- [ ] 下書きの PR で CI を通す。製品を壊した一時的なコミットを積み、足したシナリオが狙った理由で落ちるのを見てから、そのコミットを消す
