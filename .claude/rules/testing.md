---
paths:
  - "backend/**/*.test.ts"
  - "frontend/**/*.test.{ts,tsx}"
  - "backend/src/**/*test/**"
  - "backend/src/fspathtest/**"
  - "backend/src/infra/agent/claude/testdata/**"
  - "backend/src/infra/agent/codex/testdata/**"
  - "backend/src/infra/filestore/testdata/**"
  - "frontend/src/testing/**"
  - "backend/scripts/claude-*.ts"
  - "backend/scripts/codex-*.ts"
  - "e2e/**"
---

# Testing

## Rule

### 何を書くか

- 基準は「この関数が壊れたら使う人が困るか」。意味のあるテストだけを書き、テストの無い型や関数があってよい。
- 書く: 値オブジェクトの確かめ(異常と境界)、判定・計算・状態の遷移、前提が崩れたときのエラー、入力の正規化、層の境界の約束(不在と壊れた行、`code`、保存の後のイベント)。
- 書かない: 値を持つだけの型とアクセサ、型・言語・ライブラリが保証すること、作るだけの関数の戻り値、委譲だけのメソッド(RPC の要求の結線は除く。下の「main」と「画面」)、定数や文言の写し(投げるエラーの `message` は当たらない。下の「形」で確かめる)、消えたことの確認、偽物や補助そのもの(E2E の偽物 `e2e/fakes/` が Agent SDK と話せることは除く)。「条件によって出さない」ことの確認は書いてよい。
- 修正には、直す前のコードで落ちるテストを付ける。確かめの失敗で落ちることを見る(ビルドや読み込みの失敗は数えない)。落とせるテストが書けない修正は、PR に `Allow: No failing test` のラベルを付け、理由と代わりの確かめ方を本文に書く。
- テストを消すか緩めるときは、PR に `Allow: Test removal` のラベルを付け、理由を本文に書く。
- 同じ決まりは 1 つの層だけで確かめる。決まりは domain、手順は app、変換は main。

### 形

- backend は `bun:test` で、隣に `*.test.ts` を置く。形は今のファイルに合わせる。
- エラーは `instanceof` と `message` で確かめる。投げるエラーごとに、少なくとも 1 つのテストで `message` を丸ごと比べる。
- テストで共有する補助にはテストを置かない(bun が import した側でもテストを流すことがある)。domain のパッケージの補助は `<pkg>/helpers.test.ts`(境界の検査から外すため)。
- 層の依存の検査は [backend-architecture](backend-architecture.md) が持つ。

### 外に触れない

- ファイルは一時ディレクトリ(`mkdtempSync(path.join(tmpdir(), "tsumugi-<pkg>-"))`)の下にだけ書き、`afterEach` か `finally` で消す。
- `~/.claude/`・`~/.codex/`・アプリのデータの置き場所・dotfiles・利用者のワークスペースとリポジトリの本体の checkout に触れない。
- 環境変数を変えたら、前の値を `afterEach` で戻す(無かったものは `delete`)。
- ふだんのテストで本物の `claude` と `codex` を起動しない。`testdata/` の録画と偽のプロセスで確かめ、`claude` の録画を録り直すのは `backend/scripts/claude-record.ts` だけ。
  - CI の `claude-guard` と `codex-guard`(`backend/scripts/` の `*-guard-smoke.ts`)だけは例外。接続先を偽の API だけにし、ログインと利用枠を使わないことを条件とする。
- 録画から、ホームのパス・MCP サーバーの名前・メールアドレスを消す。
- 本物の `gh` と GitHub を呼ばない。実行の関数をコンストラクタで受けて差し替える。git は一時ディレクトリの本物のリポ(裸の origin と clone)で確かめる。

### macOS と Windows

- テストは両方の OS で流す。絶対パスは `fspathtest` を通す。ガードのテストは書き方を確かめるので文字列のまま。
- 流せない環境では `test.skipIf(...)` で飛ばし、できるかどうかはファイルを読み込むときに試す。テストの中で `return` して抜けない。試しに作ったものは、作るのに失敗しても投げずに消す。
- 両方の OS で流す子プロセスのテストは、`process.execPath` に `-e` で JS を渡す(`sh`・`cmd.exe` を使わない)。

### app

- 境界の型のメモリの中の偽物は `app/<ctx>/<ctx>test/fake.ts` に置き、`.test.ts` にしない。app のテストは実際のファイルに触れない。
- 確かめるのは手順・エラーの素通し・イベントの順。
- 偽物が返したものを投げるなら `rejects.toBe(X)`、domain の種類なら `rejects.toBeInstanceOf(...)` で確かめる。
- 投げっぱなしの仕事は `Recorder.waitFor` で終わりのイベントを待つ。決まった時間で寝ない。
- 「呼び出しが増えない」を `settle` で流し切るのは、偽物がマイクロタスクだけで決まるときに限る。タイマーや I/O を使う偽物では `waitFor` で待つ。
- 順番の決まりは、仕事の中で `await` を挟み、`await` せずに並べて呼んで確かめる。

### 保存データ

- `infra/filestore/compat.test.ts` と見本(`testdata/compat/`)は、保存データを読み書きできる約束。落ちたら実装を直し、今あるケースと見本を実装に合わせて変えない。ケースを足すのはよい。

### main

- RPC の要求の結線は、`backend/src/main/rpc.test.ts` の要求ごとの表 1 つで確かめる。委譲だけでも、要求がある限り、その行も表も消さない。
- `marshalError` の `code`、画面の型への変換(空でも `[]`)、受け手が投げないことを確かめる。
- 型を満たすことの確かめは `implements` か既にあるテストに置き、`compose.ts` に重ねない。

### 画面

- RPC の要求の結線は、画面の側でも `frontend/src/api/electrobun.test.ts` の要求ごとの表 1 つで確かめる。委譲だけでも、要求がある限り、その行も表も消さない。
- Vitest と Testing Library。隣に `*.test.ts(x)` を置く。偽の `Api` と `ConnectAgentEvents` を `AppContextProvider` で渡す。
- 利用者の操作と表示で確かめ、state や hook の呼び出しを確かめない。純粋な補助関数は関数ごとに確かめる。

### E2E

- 大きな流れだけを確かめる。細かい場合分けは単体のテストに書く。
- どちらの OS でも、ビルドした本物のアプリを起動して動かす。偽物は `claude` と `ghq` のコマンド(`e2e/fakes/`)だけにし、環境変数と PATH だけで差し替える。CI では配るビルドをそのまま使う。
- シナリオ(`e2e/scenarios/`)は 1 組で、両方の OS で流す。OS で違うところは `e2e/app/` に置き、シナリオで OS を見分けない。
- 本体に E2E 用の分岐を足さない。`backend/` と `frontend/` からは `e2e/` を読まない。
- 本物の `claude` を起こさないよう、偽物が見つかることを起動の前に確かめるか、PATH の先頭に置く。
- ホームと git の設定は `e2e/temp-home.ts` で一時的なものに向ける。macOS の WebKit だけは本当のホームに書くので、手元では ID を変えたアプリしか起動しない。
- 要素は役割と見えている名前で引く。待つのは画面の変化で、決まった時間で寝ない。再試行で不安定さを隠さない。
- 自動で確かめられていないことは、[docs/design.md](../../docs/design.md) 7 節の「自動の確かめの状況」に置く。確かめを足したら、その行も直す。

### push の前に

- `mise run test`・`typecheck`・`lint`・`web-lint`・`web-test` と `cd backend && bunx oxfmt --check`、`cd frontend && bun run format:check`・`bunx tsc`(`rpc/` とのずれも見つかる)。
- 画面の操作・文言か、画面とバックエンドの結線を変えたら、`mise run e2e` も流す(流せない環境では CI に任せる)。`e2e/` を変えたら、`cd e2e && bun run typecheck`・`lint`・`format:check` も流す。

## Why

- 意味のないテストは、実装を変えるたびに追従の手間だけを増やす。絞れば、テストが決まりの仕様として読める。
- 録画は公開のリポに入る。本物の `claude` と `codex` は時間とお金とログインが要る。
- E2E は遅く、落ちたときに原因が絞りにくい。結線の切れ目だけを任せれば、少ない本数で足りる。
- 寝て待つテストと、`return` で抜けるテストは、壊れていても通る。

## How to apply

- [ ] 修正のテストは、直す前のコードで落ちたか
- [ ] 壊れたら困る振る舞いを確かめているか。値を持つだけのテストや、ほかの層と重なるテストを足していないか
- [ ] 一時ディレクトリの外に書いていないか。環境変数を戻したか
- [ ] 待つのは `waitFor` か。`settle` の偽物はマイクロタスクだけか
- [ ] Windows でも通るか(パス、子プロセス、`skipIf`)

## 関連

- [backend-domain](backend-domain.md) / [backend-architecture](backend-architecture.md) / [backend-external](backend-external.md) / [error-handling](error-handling.md) / [web-architecture](web-architecture.md) / [web-ui](web-ui.md)
