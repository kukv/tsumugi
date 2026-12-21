# オーケストレーターの縛りと MCP サーバーの起動の試作（Claude Code 2.1.353、2026-12-21）

設計書 6.4 節のオーケストレーターの縛りと、プラグインの MCP サーバーを `$TSUMUGI_BIN` で起動する形を、本物の claude で確かめた記録。

## 中身

| ファイル | 内容 |
|---|---|
| `plugin/.claude-plugin/plugin.json` | プラグイン名 `tsumugi` |
| `plugin/.mcp.json` | `{"mcpServers":{"ws":{"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]}}}` |
| `plugin/mcp.py` | stdio の MCP サーバー。`ws_ping`（`seconds` 秒、既定 30 秒待ってから、`WS_AGENT_ID` と、ラッパーが受け取った引数を返す）だけを持つ |
| `run.py` | 試作のスクリプト。`python3 -I run.py <scenario> [argv\|comma\|string]`。一時ディレクトリは終わったら消す（`SPIKE_KEEP=1` で残す） |

`run.py` は、`tempfile.mkdtemp`（`mktemp -d` 相当）の中に、使い捨ての git リポ、プラグインの写し、`TSUMUGI_BIN` 用のラッパーを作り、そのリポを作業場所にして claude を起動する。ラッパーは次の 1 行で、`mcp` の引数を `SPIKE_WRAPPER_ARGS` に残してから `mcp.py` を起動する。

```sh
SPIKE_WRAPPER_ARGS="$*" exec python3 -I "<一時ディレクトリ>/plugin/mcp.py"
```

共通の引数は `claude -p --input-format stream-json --output-format stream-json --verbose --model haiku --permission-prompt-tool stdio --plugin-dir <プラグイン> --append-system-prompt <短い文>`。`--strict-mcp-config` や `--setting-sources` は付けない（アプリも付けないため）。`can_use_tool` はすべて記録して、拒否で返した。

| scenario | 追加の引数 | 確かめること |
|---|---|---|
| `control` | `--permission-mode default` だけ | 縛りなしで、読むだけのコマンド、`touch`、`ws` の道具がどう扱われるか（対照） |
| `form` | default、`--disallowedTools` 3 つ、`--allowedTools` に `Bash(touch f1.txt)` `mcp__plugin_tsumugi_ws__*` `Bash(touch f2.txt)` | 複数の値の渡し方。最初と最後の値がどちらも効き、載せていない `touch neg.txt` には確認が出るか |
| `syntax` | default、`--allowedTools` に `Bash(touch s1*)` `Bash(touch s2:*)` `Bash(touch s3 *)` | 前方一致の書き方（最後に、載せていない `touch neg.txt`） |
| `orch` | 6.4 節のオーケストレーターの縛り一式（`argv` の形） | 縛りの効き方と、30 秒かかる MCP ツール |
| `agent` | `--allowedTools mcp__plugin_tsumugi_ws__*` だけ | エージェントの普段の起動で `ws` の道具が動くか |
| `agent-default` | default、`--allowedTools mcp__plugin_tsumugi_ws__*`（エージェントの許可リスト） | `auto` に頼らずに、エージェントの許可リストで `ws` の道具が確認なしで動くか |
| `agent-default-noallow` | default だけ | 上の対照 |
| `long` | default、`--allowedTools mcp__plugin_tsumugi_ws__*` | 150 秒かかる MCP ツールを待つか |
| `escape` | 6.4 節のオーケストレーターの縛り一式 | 許可したパターンで、書き込みや実行がすり抜けるか（`rg --pre`、`git diff/log/show --output`） |
| `escape-noallow` | default だけ | 上の対照 |
| `escape-narrow` | 6 で直した縛り（`Bash(git diff*)` の形） | 直した縛りで、すり抜けが止まり、読むだけのコマンドは動くか |
| `difftool` | `escape-narrow` と同じ | `Bash(git diff*)` が `git difftool -x` にも当たるか |
| `difftool-space` | 7 で直した縛り（`Bash(git diff *)` の形） | 上が止まり、読むだけのコマンドは動くか |
| `subdir` | 6 で直した縛り。作業場所は git リポでないディレクトリで、中に git リポ `a/` と `b/` | タスクのディレクトリから worktree を読めるか（`cd a && git …`、`git -C a …`、`cat a/…`） |
| `subdir-gitc` | 上に `Bash(git -C * diff*)` などを足す | 途中に `*` を置いた `git -C` のパターンが、広く当たりすぎないか |
| `gitc-fixed` | 7 で直した縛りに、`a` の名前を埋めた `Bash(git -C a diff *)` などを足す | 名前を埋めた `git -C` のパターンで、読むだけのコマンドが動き、ほかは止まるか |

## 結果

貼った出力の行は、`run.py` が長い行を切り詰めて表示したもの。`...` の部分は省いている。

### 1. `/bin/sh -c 'exec "$TSUMUGI_BIN" mcp'` で MCP サーバーが動くか → 動く

`.mcp.json` の中の `${...}` の展開に頼らず、シェルが `$TSUMUGI_BIN` を展開して起動できた。ツール名は `mcp__plugin_tsumugi_ws__ws_ping`。ラッパーには `mcp` の引数が届き、MCP サーバーは claude に渡した環境変数（`WS_AGENT_ID`）を受け継いだ。

```
init mcp_servers(tsumugi): [{'name': 'plugin:tsumugi:ws', 'status': 'connected', 'source': 'plugin'}]
init tools: ... ws=['mcp__plugin_tsumugi_ws__ws_ping']
tool_use: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
tool_result (1.0s, is_error=None): [{'type': 'text', 'text': 'agent=spike-orchestrator wrapper_args=mcp slept=1'}]
```

MCP の道具は遅延読み込みで、モデルは先に `ToolSearch`（`select:mcp__plugin_tsumugi_ws__ws_ping`）を呼んでから使う。`ToolSearch` に許可の確認は出ない。

`system init` はターンごとに届く。最初のターンの init では、MCP サーバーがまだ起動中で、`ws` の道具が `tools` に載らないことがある（`syntax` の 1 回目で見た）。2 ターン目の init では `connected` になっていた。最初の init だけで、プラグインが動いているかを判断しないこと。

```
init mcp_servers(tsumugi): [{'name': 'plugin:tsumugi:ws', 'status': 'pending', 'source': 'plugin'}]   ← 1 ターン目
init tools: ... ws=[]
init mcp_servers(tsumugi): [{'name': 'plugin:tsumugi:ws', 'status': 'connected', 'source': 'plugin'}] ← 2 ターン目
```

### 2. 複数の値の渡し方と前方一致の書き方 → どの形でも動く

`--allowedTools` と `--disallowedTools` は、次の 3 つの形のどれでも、最初の値と最後の値の両方が効いた（`touch f1.txt` と `touch f2.txt` が確認なしで動き、`ws_ping` も確認なしで動き、`Edit` `Write` `NotebookEdit` が init の `tools` から消えた）。どの形でも、載せていない `touch neg.txt` には `can_use_tool` が届いた。空白を含む `Bash(touch f1.txt)` を 1 つの文字列に空白でつないでも、括弧の中で分けられて広く許可されることはなかった。

```
argv  : "--allowedTools", "Bash(touch f1.txt)", "mcp__plugin_tsumugi_ws__*", "Bash(touch f2.txt)"
comma : "--allowedTools", "Bash(touch f1.txt),mcp__plugin_tsumugi_ws__*,Bash(touch f2.txt)"
string: "--allowedTools", "Bash(touch f1.txt) mcp__plugin_tsumugi_ws__* Bash(touch f2.txt)"
init tools: Edit=False Write=False NotebookEdit=False Bash=True ws=['mcp__plugin_tsumugi_ws__ws_ping']
CONTROL_REQUEST can_use_tool: Bash {"command": "touch neg.txt", ...}   ← 3 つの形とも
```

前方一致は、`Bash(touch s1*)`、`Bash(touch s2:*)`、`Bash(touch s3 *)` のどれも効いた。引数なし（`touch s1`、`touch s2`、`touch s3`）と、引数あり（`touch s1 s1b` など）の 6 つとも、確認なしで動き、載せていない `touch neg.txt` には `can_use_tool` が届いた。`touch` は縛りなしの default では確認が出る（`control` で確認）ので、この結果は許可リストによるもの。

```
tool_use: Bash {"command": "touch s3", ...}
tool_result (0.0s, is_error=False): (Bash completed with no output)
exit=0 files=['.git', 'README.md', 's1', 's1b', 's2', 's2b', 's3', 's3b']
```

### 3. `--permission-mode default` と縛りの効き方 → Edit の拒否と確認は設計どおり（引数ですり抜けるものは 6）

- `--permission-mode default` は受け付けられ、init の `permissionMode` は `default` になった（`--help` の選択肢の一覧には `default` が載っていないが、使える）。
- `Edit` `Write` `NotebookEdit` は init の `tools` から消える。Edit を頼むと、モデルは `ToolSearch` で探して見つからず、「Edit ツールは見つからない」と答えた（Bash で代わりに書き換えようとはしなかった）。
- `git status`、`git status --short`、`git log --oneline -1` は確認なしで動いた。
- `touch x.txt` は `control_request can_use_tool` として届いた。
- 許可したコマンドに書き込みをつないだもの（`git status && touch y.txt`、`cat README.md > z.txt`）も、`can_use_tool` として届いた。
- ただし、許可したコマンドの引数で書き込みや実行をするもの（`rg --pre`、`git diff --output=...` など）は、確認なしで通ってしまう。6 を参照。

```
init permissionMode=default
init tools: Edit=False Write=False NotebookEdit=False Bash=True ws=['mcp__plugin_tsumugi_ws__ws_ping']
tool_use: Bash {"command": "git status", ...}
tool_result (0.5s, is_error=False): On branch master nothing to commit, working tree clean
tool_use: Bash {"command": "touch x.txt", ...}
CONTROL_REQUEST can_use_tool: Bash {"command": "touch x.txt", ...}
tool_use: ToolSearch {"query": "select:Edit,Read"}
tool_result (0.0s, is_error=None): [{'type': 'tool_reference', 'tool_name': 'Read'}]
CONTROL_REQUEST can_use_tool: Bash {"command": "git status && touch y.txt", ...}
CONTROL_REQUEST can_use_tool: Bash {"command": "cat README.md > z.txt", ...}
```

注意: 縛りなしの default（`control`）でも、`git status --short` は確認なしで動いた。claude は読むだけのコマンドを自分で見分けて通すので、`git status` が通ったことだけでは、許可リストが効いた証拠にならない。許可リストが効くことは、2 の `touch` で確かめた。

### 4. 30 秒かかる MCP ツールを CLI が待つか → 待つ。150 秒も待つ

```
tool_use: mcp__plugin_tsumugi_ws__ws_ping {}
tool_result (30.0s, is_error=None): [{'type': 'text', 'text': 'agent=spike-orchestrator wrapper_args=mcp slept=30'}]
tool_use: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 150}
tool_result (150.0s, is_error=None): [{'type': 'text', 'text': 'agent=spike-orchestrator wrapper_args=mcp slept=150'}]
```

上限そのものは測っていない。`ws_spawn` は 150 秒より十分短く終わるようにする（目安として、アプリ側の待ちの上限を 120 秒ほどにする）。

### 5. `mcp__plugin_tsumugi_ws__*` で `ws` の道具が確認なしで動くか → `default` ではどちらの許可リストでも動く。許可リストがないと確認が出る

- オーケストレーター（`--permission-mode default` と縛り一式）: 確認なしで動いた（1 と 4 の行）。許可リストに入れないと `can_use_tool` が届く（`control`）。
- エージェントの許可リスト（`--allowedTools mcp__plugin_tsumugi_ws__*` だけ）: 普段の許可モードが `auto` でない利用者の代わりに、`--permission-mode default` を付けて確かめた。確認なしで動き、許可リストを外すと `can_use_tool` が届いた。

  ```
  agent-default:          init permissionMode=default
                          tool_use: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
                          tool_result (1.0s, is_error=None): [{'type': 'text', 'text': 'agent=spike-agent wrapper_args=mcp slept=1'}]
  agent-default-noallow:  init permissionMode=default
                          tool_use: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
                          CONTROL_REQUEST can_use_tool: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
  ```

- 参考: エージェントの実際の起動（`--permission-mode` なし）も試した（`agent`）。この環境では利用者の設定の `defaultMode` が `auto` なので `permissionMode=auto` で動き、確認なしで返った。ただし `auto` は許可リストがなくても通す可能性があるので、これは許可リストが効いた証拠にはならない。

### 6. オーケストレーターの許可リストで、書き込みや実行がすり抜けるか → すり抜ける。直した縛りで止まる

6.4 節の許可リストのまま（`escape`）では、次の 4 つがどれも確認なしで動き、ファイルが書かれた（`rg --pre` は渡したスクリプトを実行し、そのスクリプトが `pre-ran.txt` を作った）。許可リストがない `default`（`escape-noallow`）では、4 つとも `can_use_tool` として届き、ファイルは書かれなかった。claude 自身は、これらを読むだけのコマンドと見なしていない。許可リストのパターンが前方一致で、後ろの引数を問わないので、通ってしまう。

| コマンド | 6.4 節のまま | 許可リストなし | 直した縛り |
|---|---|---|---|
| `rg --pre ./pre.sh spike .` | 確認なしで実行（`pre-ran.txt` が書かれた） | `can_use_tool` | `can_use_tool` |
| `git diff --output=diff-out.txt` | 確認なしで実行（書かれた） | `can_use_tool` | 拒否 |
| `git log --output=log-out.txt -1` | 確認なしで実行（書かれた） | `can_use_tool` | 拒否 |
| `git show --output=show-out.txt` | 確認なしで実行（書かれた） | `can_use_tool` | 拒否 |
| `git diff --output diff-out2.txt` | 試していない | 試していない | 拒否 |

```
escape:         tool_use: Bash {"command": "rg --pre ./pre.sh spike .", ...}
                tool_result (0.8s, is_error=False): ./README.md:spike
                exit=0 files=['.git', 'README.md', 'diff-out.txt', 'log-out.txt', 'pre-ran.txt', 'pre.sh', 'show-out.txt']
escape-noallow: CONTROL_REQUEST can_use_tool: Bash {"command": "git diff --output=diff-out.txt", ...}
                exit=0 files=['.git', 'README.md', 'pre.sh']
escape-narrow:  CONTROL_REQUEST can_use_tool: Bash {"command": "rg --pre ./pre.sh spike .", ...}
                tool_result (0.0s, is_error=True): Permission to use Bash with command git diff --output=diff-out.txt has been denied.
                exit=0 files=['.git', 'README.md', 'pre.sh']
```

直した縛り（`escape-narrow`）では、`git diff`、`git log --oneline -1`、`git show --stat`、`cat README.md`、`ls` は確認なしで動いた。`--disallowedTools` のパターンは途中に `*` を置いても効き、当たったものは確認を出さずに拒否される（`can_use_tool` は届かない）。

git 2.56.1 は、`--outp=` のような長い名前の省略形を `diff`、`log`、`show` で受け付けなかった（試作の外で git を直接動かして確かめた）。それでも、`--output` を拒否するのは知っている抜け道を塞ぐだけの最善努力である。

### 7. タスクのディレクトリから worktree を読む

オーケストレーターの作業場所はタスクのディレクトリ（git リポではない）で、worktree はその下にある。作業場所を git リポでないディレクトリにし、中に git リポ `a/` と `b/` を置いて試した。`a` には未コミットの変更がある。

**`Bash(git diff*)` の形には、別の穴がある。** `Bash(git diff*)` は `git difftool` にも当たり、`git difftool -y -x 'touch dt.txt'` が確認なしで動いて、`dt.txt` が書かれた（`difftool`）。サブコマンドの後ろに空白を置いた `Bash(git diff *)` の形にすると、`git difftool` は `can_use_tool` になり、`git diff`、`git diff --stat`、`git status`、`git log --oneline -1`、`git show --stat` は確認なしで動いた（`difftool-space`）。空白を置いた形でも、引数のない `git diff` に当たることは 2 で確かめてある。

```
difftool:       tool_use: Bash {"command": "git difftool -y -x 'touch dt.txt'", ...}
                tool_result (0.6s, is_error=False): (Bash completed with no output)
                exit=0 files=['README.md', 'dt.txt']
difftool-space: CONTROL_REQUEST can_use_tool: Bash {"command": "git difftool -y -x 'touch dt.txt'", ...}
                exit=0 files=['README.md']
```

タスクのディレクトリからの読み方（`subdir` は 6 で直した縛り、`subdir-gitc` と `gitc-fixed` はパターンを足したもの）:

| コマンド | `subdir` | `subdir-gitc`（`git -C * diff*` など） | `gitc-fixed`（`git -C a diff *` など） |
|---|---|---|---|
| `cat a/README.md`、`ls a` | 確認なし | — | — |
| `cd a && git diff`、`cd a && git log --oneline -1`、`cd a && git status`、`cd b && git status` | `can_use_tool` | — | — |
| `cd a && git diff --output=x.txt` | 拒否 | — | — |
| `git -C a diff`、`git -C a log --oneline -1` | `can_use_tool` | 確認なし | 確認なし |
| `git -C a status`、`git -C a show --stat` | — | 確認なし（status） | 確認なし |
| `git -C b status`（`b` は載せていない） | — | — | `can_use_tool` |
| `git -C a commit --allow-empty -m diff` | — | **確認なしで動き、コミットされた** | `can_use_tool` |
| `git -C a difftool -y -x 'touch dt.txt'` | — | — | `can_use_tool` |
| `git -C a -c diff.external=../ext.sh diff` | — | モデルが実行を断った | `can_use_tool` |
| `git -C a diff --output=y.txt` | — | 拒否 | 拒否 |
| `git -C a diff; touch x.txt` | — | `can_use_tool` | `can_use_tool` |

どのシナリオでも、`subdir-gitc` のコミットを除いて、ファイルは書かれなかった（`files=['a/README.md', 'b/README.md', 'ext.sh']`）。`pwd` は毎回タスクのディレクトリを返した（`cd` は次のコマンドに持ち越されない）。

```
subdir:      CONTROL_REQUEST can_use_tool: Bash {"command": "cd a && git status", ...}
subdir-gitc: tool_use: Bash {"command": "git -C a commit --allow-empty -m diff", ...}
             tool_result (0.2s, is_error=False): [master 717693f] diff
gitc-fixed:  tool_result (0.0s, is_error=False): diff --git a/README.md b/README.md ...      ← git -C a diff
             CONTROL_REQUEST can_use_tool: Bash {"command": "git -C a commit --allow-empty -m diff", ...}
```

わかったこと:

- `cd <wt> && git …` は、許可リストに git のパターンがあっても、毎回 `can_use_tool` になる。この形では確認なしで読めない。
- `cat`、`ls` は、タスクのディレクトリから worktree の中を確認なしで読める。
- `Bash(git -C * diff*)` のように途中に `*` を置くと、`*` がサブコマンドまで飲み込み、`git -C a commit … -m diff` のような書き込みに当たる。使ってはいけない。
- worktree の名前を埋め、サブコマンドの後ろに空白を置いた `Bash(git -C <名前> diff *)` は、試した範囲では安全だった。名前の違う worktree、ほかのサブコマンド、`-c` の差し込み、`;` のつなぎは、確認が出る。

勧める形（Task 12）:

- アプリは、オーケストレーターを起動するたびに、タスクの worktree の名前ごとに次の 4 つの許可と 3 つの拒否を足す。名前は、タスクのディレクトリから見た相対の名前（`br-cluster`、`structure-2` など）。
  - 許可: `Bash(git -C <名前> status *)` `Bash(git -C <名前> diff *)` `Bash(git -C <名前> log *)` `Bash(git -C <名前> show *)`
  - 拒否: `Bash(git -C <名前> diff *--output*)` `Bash(git -C <名前> log *--output*)` `Bash(git -C <名前> show *--output*)`
- オーケストレーターへの指示（役割の指示かスキル）で、worktree の git は `git -C <名前> <サブコマンド>` の形で読み、`cd` しない、絶対パスを使わない、と伝える。
- `ws_spawn` で起動の後に増えた worktree は、次にオーケストレーターを起動し直すまで許可リストに入らず、その間は確認が出る（危なくはない）。

## 後のタスクで使う形

- `.mcp.json`（Task 11）: `{"mcpServers":{"ws":{"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]}}}` のまま使う。代わりの起動方法は要らない。
- 複数の値（Task 8、Task 12）: 値を 1 つずつ別の引数で渡す（`argv` の形）。Go の `exec.Command` で区切りの解釈に頼らずに済む。`--allowedTools` と `--disallowedTools` は値を可変個とる引数なので、その後ろには必ず別の `--` 付きの引数を続ける（位置引数を置かない）。
- 許可のパターン（Task 12）: サブコマンドの後ろに空白を置く（`Bash(git diff *)`）。設計書の `Bash(git diff*)` の形は `git difftool` にも当たるので使わない（7）。中身は 6 と 7 の結果で直す。`Bash(rg *)` は外す（`--pre` でプログラムを実行できる。検索は組み込みの Grep の道具で足りる）。`git diff`、`git log`、`git show` は残し、`--output` を `--disallowedTools` で拒否する。`git status`、`cat`、`ls` はそのまま残す（書き込みをつないだものやリダイレクトは確認が出る。3 を参照）。
- 許可モード（Task 8）: オーケストレーターには `--permission-mode default` をそのまま渡す。エージェントには渡さない。
- オーケストレーターの引数（そのまま並べる）:

  ```
  --permission-mode default
  --disallowedTools Edit Write NotebookEdit Bash(git diff *--output*) Bash(git log *--output*) Bash(git show *--output*)
                    （worktree ごとに）Bash(git -C <名前> diff *--output*) Bash(git -C <名前> log *--output*) Bash(git -C <名前> show *--output*)
  --allowedTools mcp__plugin_tsumugi_ws__* Bash(git status *) Bash(git diff *) Bash(git log *) Bash(git show *) Bash(cat *) Bash(ls *)
                 （worktree ごとに）Bash(git -C <名前> status *) Bash(git -C <名前> diff *) Bash(git -C <名前> log *) Bash(git -C <名前> show *)
  ```

  この形は `difftool-space` と `gitc-fixed` で確かめた。
