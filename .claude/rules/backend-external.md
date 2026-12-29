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
- アプリの状態は `infra/config` の `appSupportDir()` の下だけに置く。リポジトリの中にアプリのファイルを書かない。

### git と gh

- 本体の checkout を書き換えない。読むほかにしてよいのは `fetch`・`worktree add`/`worktree remove`・`branch -D` と、worktree のフォルダがもう無いときだけの `worktree prune`。例外は、Linux でサンドボックスを掛ける前に、中身が `.` の `commondir` を本体の `.git` に置くことだけ。
- エージェントの worktree では、読むほかに、`ws_branch`/`ws_spawn` の `switch -c`(保存に失敗したら戻す)だけ。push はアプリがせず、エージェントに任せる。例外は、下の「アプリが代わりに流す git」。
- 未コミットの変更は `git --no-optional-locks status` で見る。
- worktree の展開で読む object は、本体の `.git/objects` からでなく、元にするコミット 1 つ分をアプリの置き場に写したものにする(`infra/git/base.ts`)。本体の object はエージェントが書け、確かめたあとでも差し替えられるため。
- 展開は終了コードだけで成功とみなさず、全部のファイルが書けたことを確かめてからフックを動かす。
- `gh` は読むだけ。PR はエージェントが作る。

### アプリが代わりに流す git

- WSL の画面なし版でサンドボックスを使うときだけ、中から鍵を使えないので、署名(`infra/signing`)と push と取得(`infra/git/hostgit.ts`)をアプリがする。macOS と Windows には何も渡さない。
- worktree と、本体の `.git` の objects・refs・logs・index は、エージェントが書ける。そこに仕込まれた hooks・設定・filter の命令を動かさない。
- 作業ファイルに触れる命令(`status`・`diff`・`add`・`commit`)は流さない。調べるのと push は hooks も設定も無い空の置き場から、参照を書く命令は `HEAD` と `commondir` だけの置き場から、hooks を切って流す。
- 本体に書く git は、手元だけで終わるものにし、bubblewrap で包んで本体の `.git` の外に書けなくする(refs や logs に外へのリンクを張られるため)。鍵と通信の要る取得は、アプリの置き場で済ませてから写す。
- object の中身と git の答えは偽れるので、送ってよいかの判断(早送りか、署名があるか)に使わない。読んだバイト列から SHA を計算し直し、合ったものだけをたどる(`infra/git/history.ts`)。push には、いつも lease を付ける。
- リードのサンドボックスの中では消せない手元のブランチとタグも、アプリが消す(`ws_delete_ref`)。消してよいのは `refs/heads/` と `refs/tags/` だけで、デフォルトブランチ、担当ブランチ、チェックアウト中のブランチは、どんな指定でも消さない。確かめたときの SHA を条件にして消し、その SHA を返す。
- チェックアウト中かは git に聞かず、本体の `.git` の決まった場所を、リンクをたどらず大きさの上限を付けて直に読む。1 つでも読めなければ断る。
- 守るブランチは名前で比べるが、git はばらの参照をファイルのパスとして消す。途中のフォルダがリンクのとき、フォルダの一覧の名前と渡された名前が完全に一致しないとき、守るブランチと同じファイルになるときは断る。
- 利用者の設定は、出どころを確かめて読み、要るものだけを渡す。読んでよいのは、利用者とシステムの設定、本体の設定と、そこから取り込まれたものだけ。エージェントの書ける場所から来たものが 1 つでもあれば断る。
- 外で動くコマンドの設定(`core.sshCommand`・`credential.*.helper`・`gpg.ssh.program`)が、エージェントの書ける場所のパスを含んでいれば断る。`!sh -c …` のようにシェルの中で組み立てられるパスまでは見切れない。`~/.ssh/config` の `ProxyCommand` などは見ていない。
- 署名は、利用者の鍵で中身に正しく付いていることまで確かめる。計算は `ssh-keygen` に任せる。
- 署名するのは git のコミットとタグだけ。鍵とプログラムは利用者の設定から取り、要求の中身で決めない。だれの要求かは置き場で決める。
- 署名できなければコミットを失敗させ、署名なしで通さない。
- 要求と返事の置き場は、エージェントが書ける専用のキャッシュの下に置かない。中から書けるのは、自分の要求の置き場だけ。

### 外のコマンド

- 外のコマンドは `infra/proc/proc.ts` の `run` だけで流し、シェルを通さない(`shell: false`)。
- `env` はこのプロセスの環境変数に重ねる(Windows は名前の大文字と小文字を区別しない)。
- `run` は 0 以外の終了で投げず、`code` を返す。
- 上限は `withTimeout(signal, ms)` で付ける。`run` を呼ぶ側の共通の助けは `proc` に置き、パッケージごとに写さない。
- 取り消されたら子を止め(`SIGKILL`、Windows は TerminateProcess)、子が終わってから `signal.reason` を投げる。
- claude と、WSL の中の tsumugi は `spawnGroup` で起こし、子孫ごと止める(POSIX はプロセスグループ、Windows は `taskkill /T /F`)。Job Object と `bun:ffi` は使わない。`killSync` は Windows でも taskkill が終わるまで待つ。
- 孫が出力のパイプを持ったままなら、上限つきで待つのをやめ、読めた分を結果にする。
- 実行ファイルを探すとき(`lookPath`)、作業ディレクトリと、PATH の空や相対の項目を見ない。Windows は `.exe` だけを起こし、`.cmd`/`.bat` は起こさない(claude も `claude.exe` だけ)。`cmd` が区切りを含めば、探さずにそのまま使う。
- 標準出力と標準エラーは UTF-8 で読む。`wsl.exe` だけは、版によって UTF-16LE で書くので `decode` を渡す。

### ガード

- 役割の範囲のフック(`checkTool`)の matcher は `Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent`。
- スキルの `!` のシェル(`PreSkillShellCommand`)にも同じ `checkTool` を掛け、`tool_name` が `Bash`・`PowerShell` でなければ拒否する。
- リモート接続の鍵の置き場所(`infra/config` の `remoteDir()`)は、どの道具にも読ませない。フック(`checkSecrets`)は matcher を付けず、利用者の MCP の道具を含む全部の道具と、スキルの `!` のシェルに掛ける。Claude Code の拒否の決まり(`Read(…)`)とサンドボックスでも塞ぐ。
- WSL の中の tsumugi には、Windows 側の鍵の置き場所を起動の引数で渡し、自分のものと同じく塞ぐ。渡されなければ起動しない。
- フックは確かめられなければ拒否する(fail closed。`onFailure: "block"`)。
- エージェントには `EnterWorktree`/`ExitWorktree` を `disallowedTools` で禁じる。`Agent` の `isolation: "worktree"` は拒否する。
- 道具の名前と種類に `,` を入れない(SDK が `,` でつないで CLI に渡す)。
- パスはリンクをたどった本当のパスで判断する(Windows の junction もリンクとみなす)。リンクの先を読めないときと、たどるリンクが多すぎるときは拒否する。
- パスの書き方は、OS ではなく worktree のパスの形で `domain/guard` が選ぶ。

### サンドボックス

- ワークスペースでサンドボックスを使うとき、エージェントとリードの Bash を縛る。掛けられないときと、範囲を組めないときは起動を失敗にし、縛りなしで動かさない。Linux では、起動の前に bubblewrap と socat を確かめ、無ければ入れ方を出す。
- 書けるのは役割の範囲(`domain/sandbox`)と、道具の専用のキャッシュだけ。利用者のキャッシュは開けず、専用のキャッシュをサンドボックスの外で動くものに使わせない。サンドボックスの外で走る git に命令を仕込める場所(本体の git の置き場の hooks と config、worktree の git の置き場の指し先)は塞ぐ。道具を入れる場所は開けない。
- 鍵の置き場所は、読むのも書くのも塞ぐ。送り直す範囲にも入れる。
- 通信は許可リストの先だけに許す。Unix のソケットは SSH のエージェントのものだけを許し、全部は許さない。
- 範囲が増えたら、動いているリードに送り直す。送り直せなくても道具の結果は変えない。
- 使用率とコマンドの一覧を取るための起動には掛けない。Windows では渡さない。

### リンク・OS・fs

- フォルダを消すとき、リンク(junction も)はリンクそのものを消し、行き先をたどらない。
- OS で変わるところは infra の中で、同じファイルの `process.platform === "win32"` で分ける。外に出す関数と型は OS で変えない。
- `signal` を受けるメソッドの fs は `node:fs/promises` を使い、同期の `xxxSync` で木を歩かない。起動のときに一度だけ呼ぶ関数は同期でよい。
- 壊れた保存データのエラーは [error-handling](error-handling.md) に従う。

## Why

- 利用者の `~/.claude/` や本体の checkout を書き換えると、アプリの外の作業を壊す。
- 起動を `run` に集めれば、シェルを通さないこと、取り消しが子に届くこと、Windows の探し方が、どの呼び出しでもそろう。パスに空白・日本語・`'` があっても壊れない。
- 取り消しで子を止めずに Promise だけを終えると、git や gh が裏で動き続け、リポのロックを持ったまま残る。
- 作業ディレクトリを探すと、利用者のリポに置かれた `gh.exe` などを起こしてしまう。
- `status` がロックを取ると、くり返し見るあいだにエージェントの `git add` や `git commit` が失敗する。
- サンドボックスの外の git がエージェントの書いた hooks や設定を読むと、縛りの外で任意の命令が動く。
- ガードは安全の境目なので、一覧の漏れも、フックの失敗で道具が動くことも穴になる。リンクをたどらずに判断すると、リンク越しに worktree の外へ書ける。
- ガードは Bash のコマンドの字面しか見ないので、スクリプトや子のプロセスの書き込みは止められない。サンドボックスは OS で止めるので、字面によらない。縛れないまま動かすと、その穴が開いたままになる。
- 鍵を読めたエージェントは、別の PC で任意のコマンドを動かせる。Windows ではサンドボックスが使えず、Bash は字面でしか見られないので、守りを重ねる。
- `signal` を受けるメソッドで同期の fs を使うと、イベントループが止まる。

## How to apply

- [ ] 新しいコマンドは `run` で流し、`signal` を渡し、上限を `withTimeout` で付けたか
- [ ] git の新しい操作が、本体と worktree で許した操作の中にあるか。GitHub に書く操作を足していないか
- [ ] 道具を通す・止める決まりを変えたとき、matcher と `PreSkillShellCommand` の両方を見たか
- [ ] サンドボックスの外で流す git が、エージェントの書ける場所の命令を読まないか。守りを 1 つ外すとテストが落ちるか
- [ ] 秘密を置く場所を足したとき、`remoteDir()` の下に置いたか
- [ ] サンドボックスで開ける場所や通信の先を足したとき、サンドボックスの外の git や道具に命令を仕込める場所でないか
- [ ] OS で分けるところを infra の外に出していないか

## 関連

- [error-handling](error-handling.md) / [testing](testing.md) / [backend-architecture](backend-architecture.md)
- [docs/design.md](../../docs/design.md)
