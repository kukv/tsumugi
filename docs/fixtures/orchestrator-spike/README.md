# オーケストレーターの縛りと MCP サーバーの起動の試作（Claude Code 2.1.353、2026-12-21）

設計書 6.4 節のオーケストレーターの縛りと、プラグインの MCP サーバーを `$TSUMUGI_BIN` で起動する形を、本物の claude で確かめた記録。

## 中身

| ファイル | 内容 |
|---|---|
| `plugin/.claude-plugin/plugin.json` | プラグイン名 `tsumugi` |
| `plugin/.mcp.json` | `{"mcpServers":{"ws":{"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]}}}` |
| `plugin/mcp.py` | stdio の MCP サーバー。`ws_ping`（`seconds` 秒、既定 30 秒待ってから、`WS_AGENT_ID` と、ラッパーが受け取った引数を返す）だけを持つ |
| `run.py` | 試作のスクリプト。`python3 -I run.py <scenario> [argv\|comma\|string]` |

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
| `long` | default、`--allowedTools mcp__plugin_tsumugi_ws__*` | 150 秒かかる MCP ツールを待つか |

## 結果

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

### 3. `--permission-mode default` と縛りの効き方 → 設計どおり

- `--permission-mode default` は受け付けられ、init の `permissionMode` は `default` になった（`--help` の選択肢の一覧には `default` が載っていないが、使える）。
- `Edit` `Write` `NotebookEdit` は init の `tools` から消える。Edit を頼むと、モデルは `ToolSearch` で探して見つからず、「Edit ツールは見つからない」と答えた（Bash で代わりに書き換えようとはしなかった）。
- `git status`、`git status --short`、`git log --oneline -1` は確認なしで動いた。
- `touch x.txt` は `control_request can_use_tool` として届いた。
- 許可したコマンドに書き込みをつないだもの（`git status && touch y.txt`、`cat README.md > z.txt`）も、`can_use_tool` として届いた。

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

### 5. `mcp__plugin_tsumugi_ws__*` で `ws` の道具が確認なしで動くか → 両方の起動で動く

- オーケストレーター（`--permission-mode default`）: 確認なしで動いた（1 と 4 の行）。許可リストに入れないと `can_use_tool` が届く（`control`）。

  ```
  tool_use: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
  CONTROL_REQUEST can_use_tool: mcp__plugin_tsumugi_ws__ws_ping {"seconds": 1}
  ```

- エージェント（`--permission-mode` なし）: 確認なしで動いた。この試作を動かした環境では、利用者の設定の `defaultMode` が `auto` で、init の `permissionMode` は `auto` だった。`auto` で許可リストを外したときの振る舞いは試していない。

  ```
  init permissionMode=auto
  tool_result (1.0s, is_error=None): [{'type': 'text', 'text': 'agent=spike-agent wrapper_args=mcp slept=1'}]
  ```

## 後のタスクで使う形

- `.mcp.json`（Task 11）: `{"mcpServers":{"ws":{"command":"/bin/sh","args":["-c","exec \"$TSUMUGI_BIN\" mcp"]}}}` のまま使う。代わりの起動方法は要らない。
- 複数の値（Task 8、Task 12）: 値を 1 つずつ別の引数で渡す（`argv` の形）。Go の `exec.Command` で区切りの解釈に頼らずに済む。`--allowedTools` と `--disallowedTools` は値を可変個とる引数なので、その後ろには必ず別の `--` 付きの引数を続ける（位置引数を置かない）。
- 許可のパターン（Task 12）: 設計書の書き方のまま使える。`Bash(git status*)` `Bash(git diff*)` `Bash(git log*)` `Bash(git show*)` `Bash(rg *)` `Bash(cat *)` `Bash(ls *)`。
- 許可モード（Task 8）: オーケストレーターには `--permission-mode default` をそのまま渡す。エージェントには渡さない。
- オーケストレーターの引数（そのまま並べる）:

  ```
  --permission-mode default
  --disallowedTools Edit Write NotebookEdit
  --allowedTools mcp__plugin_tsumugi_ws__* Bash(git status*) Bash(git diff*) Bash(git log*) Bash(git show*) Bash(rg *) Bash(cat *) Bash(ls *)
  ```
