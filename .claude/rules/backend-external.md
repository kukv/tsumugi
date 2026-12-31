---
paths:
  - "backend/src/infra/**/*.ts"
  - "backend/scripts/**"
---

# 外に触れるとき

## Rule

### 書いてよい場所

- `~/.claude/` の下に書かない。同梱のプラグインは、アプリが起こしたセッションにだけ Agent SDK の `plugins` で渡す。
- エージェントにもリードにも許可のモードを渡さない。
- アプリの状態は `infra/config` の `appSupportDir()` の下だけに置く。リポジトリの中にアプリのファイルを書かない。例外は鍵の置き場所で、`config.remoteDir()` の先に置く(Windows では別の親)。

### git と gh

- 本体の checkout を書き換えない。読むほかにしてよいのは `fetch`・`worktree add`/`worktree remove`・`branch -D` と、worktree のフォルダがもう無いときだけの `worktree prune`。
- 設定の写しは `worktree add --detach` でアプリのデータの置き場所に作る。元にするのは、origin で確かめて控えたコミットの、ID のとおりと確かめた中身だけにする。手元の参照やオブジェクトはエージェントも書けるため。例外は、控えがまだ無く、origin に聞けないときだけ(手元の参照から作り、控えない)。
- エージェントの worktree では、読むほかに、`ws_branch`/`ws_spawn` の `switch -c`(保存に失敗したら戻す)だけ。push はアプリがせず、エージェントに任せる。
- 未コミットの変更は `git --no-optional-locks status --ignore-submodules=dirty` で見る。アプリの git に、作業フォルダの中の別のリポやサブモジュールの設定を読ませない(`fetch` は `--no-recurse-submodules`。設定で渡すと `.gitmodules` に負けることがあるので、引数で渡す)。
- `fetch` には `--no-write-fetch-head` を付ける(`FETCH_HEAD` がリンクだと、その先を書き換える)。
- 本体の `.git` に `commondir` があれば、どの git も流さずに断る。参照を書くか消す操作(`fetch`、`switch`、`branch -D`)と、その前に流す worktree の片付けは、git の置き場の `logs`、`refs`、`packed-refs` にリンクがあるときも断る。
- `gh` は読むだけ。PR はエージェントが作る。

### 外のコマンド

- 外のコマンドは `infra/proc/proc.ts` の `run` だけで流し、シェルを通さない(`shell: false`)。
- `env` はこのプロセスの環境変数に重ねる(Windows は名前の大文字と小文字を区別しない)。
- `run` は 0 以外の終了で投げず、`code` を返す。
- 上限は `withTimeout(signal, ms)` で付ける。`run` を呼ぶ側の共通の助けは `proc` に置き、パッケージごとに写さない。
- 取り消されたら子を止め(`SIGKILL`、Windows は TerminateProcess)、子が終わってから `signal.reason` を投げる。
- claude と、`ws_launch` で起動するアプリは `spawnGroup` で起こし、子孫ごと止める(POSIX はプロセスグループ、Windows は `taskkill /T /F`)。Job Object と `bun:ffi` は使わない。`killSync` は Windows でも taskkill が終わるまで待つ。
- 孫が出力のパイプを持ったままなら、上限つきで待つのをやめ、読めた分を結果にする。
- 実行ファイルを探すとき(`lookPath`)、作業ディレクトリと、PATH の空や相対の項目を見ない。Windows は `.exe` だけを起こし、`.cmd`/`.bat` は起こさない(claude も `claude.exe` だけ)。`cmd` が区切りを含めば、探さずにそのまま使う。
- 標準出力と標準エラーは UTF-8 で読む。

### ガード

- PreToolUse のフックは全ツールに掛ける(matcher を付けない)。担当の範囲の判定は編集とシェルと `Agent` だけ、鍵の置き場所の判定は全ツール。
- 鍵の置き場所(`config.remoteDir`)は、設定に関わらず、読み書きのどちらも断る。親のフォルダを指した検索も断り、比べるときは OS を問わず大文字と小文字を区別しない。Claude Code の `Read`・`Edit` の拒否の決まりも重ねる(発言の `@ファイル` はフックを通らない)。
- スキルの `!` のシェル(`PreSkillShellCommand`)にも同じ `checkTool` を掛け、`tool_name` が `Bash`・`PowerShell` でなければ拒否する。
- フックは確かめられなければ拒否する(fail closed。`onFailure: "block"`)。
- エージェントには `EnterWorktree`/`ExitWorktree` を `disallowedTools` で禁じる。`Agent` の `isolation: "worktree"` は拒否する。
- 道具の名前と種類に `,` を入れない(SDK が `,` でつないで CLI に渡す)。
- パスはリンクをたどった本当のパスで判断する(Windows の junction もリンクとみなす)。リンクの先を読めないときと、たどるリンクが多すぎるときは拒否する。
- パスの書き方は、OS ではなく worktree(鍵の判定では鍵の置き場所)のパスの形で `domain/guard` が選ぶ。

### Claude Code の設定を読む場所

- エージェントには、設定を作業フォルダからでなく設定の写しから読ませる。起動と再開のたびに写しを作り直して渡し、作れなければ起動しない。作業フォルダから読む形に戻さない。
- 写しと、その元のコミットの控えを、エージェントとリードの書ける所に置かない。

### サンドボックス

- ワークスペースでサンドボックスを使うとき、エージェントとリードの Bash を縛る。掛けられないときと、範囲を組めないときは起動を失敗にし、縛りなしで動かさない。
- 書けるのは役割の範囲(`domain/sandbox`)と道具のキャッシュだけ。サンドボックスの外で走る git に命令を仕込める場所(本体の git の置き場の hooks・config・`commondir`・`info/attributes`、worktree の git の置き場の指し先)と、Claude Code の設定の場所は塞ぐ。道具を入れる場所は開けない。
- 通信は許可リストの先だけに許す。Unix のソケットは SSH のエージェントのものだけを許し、全部は許さない。
- 鍵の置き場所は書き込みに加えて読み取りも塞ぎ、送り直すときも外さない。
- 範囲が増えたら、動いているリードに送り直す。送り直せなくても道具の結果は変えない。
- 道具からサンドボックスの外でコマンドを動かすのは `ws_launch` だけ。利用者が許可したリポとコマンドの組のほかは、Claude Code の許可の設定によらず、道具の処理の中で必ず利用者に確かめる。
- 使用率とコマンドの一覧を取るための起動には掛けない。Windows では渡さない。

### リンク・OS・fs

- フォルダを消すとき、リンク(junction も)はリンクそのものを消し、行き先をたどらない。
- OS で変わるところは infra の中で、同じファイルの `process.platform === "win32"` で分ける。外に出す関数と型は OS で変えない。
- `signal` を受けるメソッドの fs は `node:fs/promises` を使い、同期の `xxxSync` で木を歩かない。起動のときに一度だけ呼ぶ関数は同期でよい。
- 壊れた保存データのエラーは [error-handling](error-handling.md) に従う。

### 別の PC との通信

- TLS 1.3 だけを使う。セッションのチケットを配らない(再開した接続は、相手の証明書を確かめ直さない)。
- 照合が済むまで、届いた中身を処理せず、何も渡さない(合言葉は、サーバーの指紋を確かめてから送る)。
- 相手の証明書の指紋が取れなければ断る。
- 鍵、合言葉、コード、届いた中身をログに出さない。
- 通信の番号を伝え合う形は変えない。

## Why

- 利用者の `~/.claude/` や本体の checkout を書き換えると、アプリの外の作業を壊す。
- 起動を `run` に集めれば、シェルを通さないこと、取り消しが子に届くこと、Windows の探し方が、どの呼び出しでもそろう。パスに空白・日本語・`'` があっても壊れない。
- 取り消しで子を止めずに Promise だけを終えると、git や gh が裏で動き続け、リポのロックを持ったまま残る。
- 作業ディレクトリを探すと、利用者のリポに置かれた `gh.exe` などを起こしてしまう。
- `status` がロックを取ると、くり返し見るあいだにエージェントの `git add` や `git commit` が失敗する。
- ガードは安全の境目なので、一覧の漏れも、フックの失敗で道具が動くことも穴になる。リンクをたどらずに判断すると、リンク越しに worktree の外へ書ける。
- 鍵が読まれると別の PC とのつながりを守れない。パスを受け取る道具は増えるので、名前で絞らずに全ツールを見る。
- 作業フォルダの設定は、レビューの前にエージェントが変えられる。そこから読ませると、変えたフックや MCP サーバーが守りの外で動く。
- ガードは Bash のコマンドの字面しか見ないので、スクリプトや子のプロセスの書き込みは止められない。サンドボックスは OS で止めるので、字面によらない。縛れないまま動かすと、その穴が開いたままになる。
- `signal` を受けるメソッドで同期の fs を使うと、イベントループが止まる。

## How to apply

- [ ] 新しいコマンドは `run` で流し、`signal` を渡し、上限を `withTimeout` で付けたか
- [ ] git の新しい操作が、本体と worktree で許した操作の中にあるか。GitHub に書く操作を足していないか
- [ ] 道具を通す・止める決まりを変えたとき、`PreToolUse` と `PreSkillShellCommand` の両方を見たか
- [ ] 鍵の置き場所を、ワークスペースの設定やリモート接続のオンオフで開けていないか
- [ ] サンドボックスで開ける場所や通信の先を足したとき、サンドボックスの外の git や道具に命令を仕込める場所でないか
- [ ] OS で分けるところを infra の外に出していないか

## 関連

- [error-handling](error-handling.md) / [testing](testing.md) / [backend-architecture](backend-architecture.md)
- [docs/design.md](../../docs/design.md)
