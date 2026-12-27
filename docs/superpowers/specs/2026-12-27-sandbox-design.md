# エージェントの Bash をサンドボックスで縛る

作成日: 2026-12-27
状態: 承認済み(2026-12-27)
関連: `docs/superpowers/specs/2026-12-26-org-harness-design.md`(リードとシニアの形)、`.claude/rules/backend-external.md`(ガード)

## 1. 何を変えるか、なぜ変えるか

今は、シニアとリードの Bash を PreToolUse のフック(`domain/guard`)で、コマンドの文字列を読んで縛っている。担当の worktree の外に書かせない、ほかの worktree に触れさせない、ブランチを切り替えさせない、などである。

2026-12-26、この文字列のガードを締めるたびに、抜け道と誤った拒否の両方が出た(引用符の連結、大文字の `git`、絶対パス、`less` のログなど)。シェルの文字列を読んで書き込み先を当てるのは、原理的に追いつかない。利用者は「これ以上のガードは無駄。サンドボックスを使う」と決めた。

そこで、Claude Code に入っているサンドボックス(macOS では Seatbelt)を、tsumugi が起こすセッションごとに掛ける。Bash が書ける場所とつなげる先を OS の側で縛るので、コマンドの書き方に左右されない。

## 2. 目標・目標でないこと・失敗とみなすこと

### 目標
- シニアの Bash は、担当の worktree(と一時ディレクトリ)の外に書けない。ほかの worktree、本体のチェックアウト、ホームに書けない。
- リードの Bash は、リードの worktree(と一時ディレクトリ)の外に書けない。シニアの worktree には書けない。
- 普段の作業は止めない。worktree でのコミット(1Password の署名を含む)、SSH と HTTPS での `git push`/`fetch`、`gh`、`npm install` が通る。
- ネットワークは許可リストの先だけにつなぐ。許可リストに無い先は、許可モードが確認を出せるときは画面で聞く。
- ワークスペースごとにサンドボックスを外せる。

### 目標でないこと
- 文字列のガードを締めること、消すこと。今あるガードはそのまま残す(2 重の柵になる。ブランチの切り替えや spec の承認待ちの縛りは、サンドボックスでは表せない)。
- Edit・Write などファイルの道具の縛り。サンドボックスは Bash(とその子)だけに効く。ファイルの道具は今のガードが縛る。
- 読むことの縛り(秘密のファイルを隠す、など)。
- 許可リストを画面から足し引きすること。
- Windows でのサンドボックス(Claude Code が対応していない)。

### 失敗とみなすこと
- 普段の作業(コミット、push、PR を作る、依存を入れる)が、サンドボックスのせいで黙って落ち、利用者が理由を知れない。
- サンドボックスを掛けたつもりで、実は掛かっていない(起動の失敗を見逃して、縛りなしで動く)。
- 注: GPG の署名(gpg-agent のソケットを許していない)と、許した場所の外に状態を書く道具(`~/.local/state/mise` など)は落ちる。これは黙って落ちるのではなく、エージェントがリードに上げることで利用者に伝える。

## 3. 実機で確かめたこと(Mac、SDK 0.3.358、claude 2.1.358)

設計はこの結果に拠る。

- Bash が書けるのは cwd の下と `$TMPDIR` だけ。`/tmp`、ホーム、ほかの worktree、本体のチェックアウトは拒否される。
- cwd が worktree なら、その worktree の git の置き場(本体の `.git/worktrees/<名前>`、objects、refs)は書けて、コミットが通る。ほかの worktree の git の置き場は拒否される。
- cwd が worktree でない(リードのタスクのディレクトリ)と、中の worktree でもコミットできない。本体の `.git` を `filesystem.allowWrite` に足すと通る。
- 本体の `.git` の根を開けず、worktree の git の置き場と `objects`・`refs`・`logs`・`packed-refs`・`packed-refs.lock`・`packed-refs.new` だけを開けても、fetch・コミット・ブランチの作成・gc は通る。
- `filesystem.denyWrite` は `allowWrite` と cwd より勝つ。cwd の下も縛れる。
- `applyFlagSettings` で足した `allowWrite` と `denyWrite` は、セッションの途中でも次の Bash から効く。
- 本体の `.git` を開けても、`denyWrite` で `.git/hooks` と `.git/config` を書けなくできる。`config` を拒否すると `git config` が落ちる(`git push -u` の上流の記録も落ちるはず)。`refs` は開けたまま書ける(`git update-ref` で本体の main を動かせる)。
- 許可リスト(`network.allowedDomains`)に無い先は拒否される。許可モードが `default` なら、`canUseTool` に道具の名前 `SandboxNetworkAccess`、入力 `{ host }` で確認が届く。`auto` では届かず、拒否されたことが道具の結果に出る。
- `gh` は `enableWeakerNetworkIsolation: true` が無いと TLS の検証で落ちる。
- `npm` は `~/.npm` を `allowWrite` に足さないと落ちる。
- 1Password の署名と SSH の git は、エージェントのソケット(`SSH_AUTH_SOCK`)を `network.allowUnixSockets` に足すと通る。足さないと落ちる。SSH の先(`github.com`)も許可リストに要る。
- `settingsDelivery` を指定しないと、SDK が非推奨の警告を出す。

## 4. 考えた案

| 案 | 中身 | 得るもの | 失うもの |
|---|---|---|---|
| A. 全部許す(ほかのツールの多くの初期設定) | サンドボックスを使わず、許可確認も出さない | 手間が無い | 縛りが無い。文字列のガードの穴が残る |
| B. Docker などのコンテナで動かす | エージェントごとにコンテナを起こす | 囲いが強い | 利用者の claude・gh・鍵をコンテナに持ち込む作りが要る。重い |
| **C. Claude Code のサンドボックスをセッションごとに掛け、ワークスペースで外せる** | 本設計 | OS で縛れて、利用者の道具がそのまま使える | 許可リストやソケットの面倒を tsumugi が見る |

利用者は C を選んだ(2026-12-27)。初期設定はサンドボックスあり。

## 5. 決めたこと

### 5.1 掛ける範囲
- Mac では、シニアとリードの両方に、起動のたびにサンドボックスを掛ける。
- 使用率やコマンドの一覧を取るためだけの起動(`probeOptions`)には掛けない(Bash を動かさない)。
- `allowUnsandboxedCommands: false` にし、エージェントが `dangerouslyDisableSandbox` でサンドボックスを抜けられないようにする。
- `autoAllowBashIfSandboxed: true` にする。
- `failIfUnavailable` は既定の `true` のまま。サンドボックスが起動できなければ、縛りなしで動かさず、起動の失敗として画面に出す。
- `settingsDelivery: "initialize"` を渡す(claude 2.1.327 以上が要る。今の最低の版を確かめ、足りなければ上げる)。

### 5.2 ファイルの書き込み
- シニア: cwd は担当の worktree のまま。書ける所は cwd と下の「共通」のキャッシュで足り、`allowWrite` には何も足さない。塞ぐ所は次のとおり指定する。
  - `denyWrite`: 本体の `.git` の `HEAD`・`index`・`hooks`・`config` と、自分の worktree の git の置き場の `commondir`・`gitdir`・`config.worktree`(この 3 つを書き換えると、サンドボックスの外で走る git に別の共通の置き場の hooks や設定を読ませられる。git は普段書かない)。
  - `denyWrite`: 担当の worktree の `.git`・`.claude/settings.json`・`.claude/settings.local.json`・`.mcp.json`。`.git`(git の置き場を指すファイル)を書き換えると、アプリが走らせる `git status` に別の置き場の hooks や設定を読ませられる。Claude の設定と `.mcp.json` を書き換えると、あとでそこで始まるセッションのフックや MCP サーバーとして、サンドボックスの外でコードが走る。シニアでは Claude Code が既定で塞いでいたが、既定に頼らず指定する。
- リード: cwd はタスクのディレクトリのまま。そのうえで次を指定する。
  - `allowWrite`: タスクのリポごとの、リードの worktree の git の置き場(本体の `.git/worktrees/<名前>`)と、本体の `.git` の `objects`・`refs`・`logs`・`packed-refs`・`packed-refs.lock`・`packed-refs.new`(後ろの 2 つは git が `packed-refs` を書き換えるときに作る)。本体の `.git` の根は開けない。
  - `denyWrite`: シニアの worktree。シニアの git の置き場(本体の `.git/worktrees/<名前>`)は、共通の置き場の根を開けず cwd の外でもあるので、もともと書けない。入れずに済むので git の置き場を引かず、シニアの worktree が消えていてもリードを起動できる。リードの worktree の git の置き場の `commondir`・`gitdir`・`config.worktree`と、リードの worktree ごとの `.git`・`.claude/settings.json`・`.claude/settings.local.json`・`.mcp.json`(理由はシニアと同じ。リードでは worktree が cwd の下にあり、実機で `.git` と `.claude/settings.local.json` を書けたので、指定が要る)。本体の `.git` の根を開けないので、`hooks`・`config`・`modules`・ほかの worktree の置き場はもともと書けない(hooks と config は、サンドボックスの外で走る git に命令を仕込めるため開けない)。`refs` は開けたままにし、`git update-ref` で本体のブランチを動かせる穴は残ると割り切る(利用者の判断)。
  - `config` を塞ぐので、リードは `git push -u` で上流を記録できない。リードの指示に、push は `-u` を付けずに `git push origin HEAD` で行うよう書く(利用者の判断)。
  - シニアを足したとき、リポを足したときなど、タスクの worktree が変わるたびに、動いているリードのセッションに `applyFlagSettings` で今の範囲を送る。
  - 送れなかったとき(セッションが応えないなど)は、ログに残す。次の起動か再開では、そのときの範囲で掛け直す。それまでのあいだ、シニアの worktree に書く Bash は、今の文字列のガード(`reasonSeniorReadOnly`)が止める(**私の判断**。リードを止めると利用者とのやり取りが切れるため)。
- 共通: よく使う道具のキャッシュを `allowWrite` に足す。npm(`~/.npm`)、bun(`~/.bun/install/cache`)、pnpm(ストアの場所)、yarn(キャッシュの場所)、mise(キャッシュだけ。道具を入れる場所 `~/.local/share/mise` は開けない。入れた道具がサンドボックスの外でも使われるため。`mise install` は落ちてよい)(利用者の判断。実際の場所はビルダーが既定値と環境変数から求め、実機で確かめる)。
- 開けたキャッシュに書けることの危うさは残す(利用者の判断)。`~/.npm/_npx` の中身は npx がそのまま走らせ、bun はキャッシュの中身を確かめ直さずに使うので、キャッシュに仕込んだものがサンドボックスの外で走りうる。
- ほかの道具(cargo、go、pip など)は足さない。利用者が自分の Claude の設定のサンドボックスの指定で足すよう、案内に書く(利用者の判断)。拒否されたことは道具の結果に出るのでエージェントには分かる。画面に印は出さない。

### 5.2.1 利用者の設定との合流
- 利用者とリポの Claude の設定は今のとおり全部読ませ、そこにあるサンドボックスの指定(`allowWrite`、`allowedDomains`、`excludedCommands` など)は tsumugi の指定と合流させる(**私の判断**)。利用者が自分で書いた設定は利用者の判断として尊重し、許可リストを足したいときの手段として案内する。`allowUnsandboxedCommands: false` のとき、リポ側の一部の値は Claude Code が無視する。

### 5.3 ネットワーク
- 許可リストは決まった一覧をアプリに持たせる: GitHub(`github.com`、`api.github.com`、`*.githubusercontent.com`)と、5.2 の道具の取得先(`registry.npmjs.org`、`registry.yarnpkg.com`、mise が道具を取りに行く先など。ビルダーが実機で確かめて決める)。
- `enableWeakerNetworkIsolation: true` にする(`gh` のため)。
- 許可リストに無い先は、Claude Code の動きに任せる。許可モードが `default` のセッションでは、`SandboxNetworkAccess` の確認が今の許可確認の画面に出る。`auto` のセッションでは、Claude Code の判定に任される。

### 5.4 ソケット
- 許すソケットは、アプリが取り込んだ環境変数(ログインシェルから取り込んだもの)の `SSH_AUTH_SOCK` と、`ssh -G github.com` が返す `identityagent` の 2 つ(**私の判断**。1Password を `~/.ssh/config` の `IdentityAgent` で使う構成もあるため)。どちらも無ければ入れない。
- `allowAllUnixSockets` は使わない(ほかのソケットまで開くため)。

### 5.5 ワークスペースの設定
- ワークスペースに「サンドボックス」の設定を持たせ、初期値は「使う」。spec の承認と同じく、ワークスペースのメニューで切り替え、起動のたびに読む(動いているセッションには、次の再開から効く)。
- 「使わない」にしたワークスペースのセッションには、サンドボックスを渡さない。今の文字列のガードだけで動く。

### 5.6 Windows
- サンドボックスを渡さない。今の文字列のガードだけで動く。
- 画面に「サンドボックスなし」と分かる印を出す。ワークスペースのメニューのサンドボックスの項目は、Windows では切り替えられない形にする。

## 6. ビルダーに任せること
- サンドボックスの指定を組むところ(StartOptions に足す形、domain に置く判断と infra に置く組み立ての分け方)。Agent SDK の型は `infra/agent/claude/` の外に出さない。
- リードの範囲を送る口(`Process` に足すメソッドの名前と形)と、タスクの worktree が変わったときにそれを呼ぶところ。
- 本体の `.git` の場所の求め方(`git rev-parse --git-common-dir` など)。
- `SandboxNetworkAccess` の確認を、画面でどう見せるか(今は「道具の名前 入力」がそのまま出る。`.claude/rules/web-ui.md` の文言の決まりに合わせる)。
- 「サンドボックスなし」の印の置き場所と文言。
- サンドボックスの起動の失敗を、利用者にどう伝えるか(今の起動の失敗の見せ方に乗せる)。
- `claude-smoke` に、シニアとリードの書き込み・コミット・ネットワークの確認を足すこと。
- `.claude/rules/backend-external.md` の「ガード」に、サンドボックスの決まりを足すこと。同じファイルの「エージェントには許可のモードを渡さない(オーケストレーターだけ `default`)」は今のコードと合っていない(リードにも渡していない)ので、合わせて直す。
- `docs/design.md` への反映(段 4 でまとめて書き換えるなら、そこに回してよい)。
