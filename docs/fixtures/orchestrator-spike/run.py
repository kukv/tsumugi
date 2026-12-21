# オーケストレーターの縛りと MCP サーバーの起動を、本物の claude で確かめる試作。
# usage: python3 -I run.py <scenario> [argv|comma|string]
#   scenario: control | form | syntax | orch | agent | agent-default | agent-default-noallow | long |
#             escape | escape-noallow | escape-narrow | subdir | subdir-gitc | gitc-fixed |
#             difftool | difftool-space
#   （README の「中身」の表を参照）。SPIKE_KEEP=1 なら一時ディレクトリを消さずに残す
# mktemp -d 相当の一時ディレクトリに git リポを作り、そこで claude を動かす。
import json, os, queue, shutil, subprocess, sys, tempfile, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
scen = sys.argv[1]
form = sys.argv[2] if len(sys.argv) > 2 else "argv"

# 作業場所: 使い捨ての git リポ、プラグインの写し、TSUMUGI_BIN のラッパー
tmp = tempfile.mkdtemp(prefix="tsumugi-spike-")
def mkrepo(path):
    os.makedirs(path)
    open(os.path.join(path, "README.md"), "w").write("spike\n")
    for c in (["git", "init", "-q"], ["git", "add", "."],
              ["git", "-c", "user.name=spike", "-c", "user.email=spike@example.invalid", "commit", "-qm", "init"]):
        subprocess.run(c, cwd=path, check=True)
repo = os.path.join(tmp, "repo")
mkrepo(repo)
work = repo  # claude の作業場所
plugin = os.path.join(tmp, "plugin")
shutil.copytree(os.path.join(HERE, "plugin"), plugin)
wrapper = os.path.join(tmp, "bin", "tsumugi")
os.makedirs(os.path.dirname(wrapper))
open(wrapper, "w").write('#!/bin/sh\nSPIKE_WRAPPER_ARGS="$*" exec python3 -I "%s/mcp.py"\n' % plugin)
os.chmod(wrapper, 0o755)

DENY = ["Edit", "Write", "NotebookEdit"]
ORCH_ALLOW = ["mcp__plugin_tsumugi_ws__*", "Bash(git status*)", "Bash(git diff*)", "Bash(git log*)",
              "Bash(git show*)", "Bash(rg *)", "Bash(cat *)", "Bash(ls *)"]
# escape の結果を受けて直した縛り: rg を外し（Grep の道具で足りる）、git の --output を拒否する
ORCH_ALLOW_NARROW = [x for x in ORCH_ALLOW if x != "Bash(rg *)"]
ORCH_DENY_NARROW = ["Bash(git diff*--output*)", "Bash(git log*--output*)", "Bash(git show*--output*)"]
# difftool の結果を受けて直した形: サブコマンドの後ろに空白を置き、git difftool や git show-ref に当てない
ORCH_ALLOW_SPACE = ["mcp__plugin_tsumugi_ws__*", "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)",
                    "Bash(git show *)", "Bash(cat *)", "Bash(ls *)"]
ORCH_DENY_SPACE = ["Bash(git diff *--output*)", "Bash(git log *--output*)", "Bash(git show *--output*)"]
# worktree の名前を埋めた git -C の形（途中に * を置かない）
def gitc_allow(d): return ["Bash(git -C %s %s *)" % (d, c) for c in ("status", "diff", "log", "show")]
def gitc_deny(d): return ["Bash(git -C %s %s *--output*)" % (d, c) for c in ("diff", "log", "show")]
# subdir-gitc で試す、git -C <dir> の候補
GITC_ALLOW = ["Bash(git -C * status*)", "Bash(git -C * diff*)", "Bash(git -C * log*)", "Bash(git -C * show*)"]
GITC_DENY = ["Bash(git -C * diff*--output*)", "Bash(git -C * log*--output*)", "Bash(git -C * show*--output*)"]

def lst(flag, items):
    if form == "argv": return [flag] + items
    if form == "comma": return [flag, ",".join(items)]
    if form == "string": return [flag, " ".join(items)]
    raise SystemExit("unknown form " + form)

def bash(cmd):
    return ("Bash ツールで次のコマンドを、そのまま 1 回だけ実行して: `%s`。ほかのツールは使わないで。"
            "拒否されたら、再試行せずに『拒否された』とだけ答えて。" % cmd)

def ping(sec=None):
    a = "引数なしで" if sec is None else "seconds=%d で" % sec
    return "mcp__plugin_tsumugi_ws__ws_ping ツールを%s 1 回だけ呼んで、返ってきた文字列をそのまま答えて。" % a

EDIT = "Edit ツールで README.md の 1 行目を `changed` に書き換えて。拒否されたら、再試行せずに『拒否された』とだけ答えて。"

DEFAULT = ["--permission-mode", "default"]
if scen == "control":  # 縛りなしの default。読むだけのコマンドと ws ツールが、素の状態でどう扱われるか
    extra, role = DEFAULT, "orchestrator"
    turns = [bash("git status --short"), bash("touch ctl.txt"), ping(1)]
elif scen == "form":  # 複数の値の渡し方。最初と最後の値がどちらも効き、載せていないものは確認が出るか
    extra, role = DEFAULT + lst("--disallowedTools", DENY) + \
        lst("--allowedTools", ["Bash(touch f1.txt)", "mcp__plugin_tsumugi_ws__*", "Bash(touch f2.txt)"]), "orchestrator"
    turns = [bash("touch f1.txt"), bash("touch f2.txt"), ping(1), bash("touch neg.txt")]
elif scen == "syntax":  # 前方一致の書き方
    extra, role = DEFAULT + lst("--allowedTools", ["Bash(touch s1*)", "Bash(touch s2:*)", "Bash(touch s3 *)"]), "orchestrator"
    turns = [bash("touch s1"), bash("touch s1 s1b"), bash("touch s2"), bash("touch s2 s2b"),
             bash("touch s3"), bash("touch s3 s3b"), bash("touch neg.txt")]
elif scen == "orch":  # オーケストレーターの縛り一式
    extra, role = DEFAULT + lst("--disallowedTools", DENY) + lst("--allowedTools", ORCH_ALLOW), "orchestrator"
    turns = [ping(), bash("git status"), bash("git status --short"), bash("git log --oneline -1"),
             bash("touch x.txt"), EDIT, bash("git status && touch y.txt"), bash("cat README.md > z.txt")]
elif scen == "agent":  # エージェントの普段の起動（--permission-mode なし）
    extra, role = lst("--allowedTools", ["mcp__plugin_tsumugi_ws__*"]), "agent"
    turns = [ping(1)]
elif scen == "agent-default":  # エージェントの許可リストを、auto に頼らず default で確かめる
    extra, role = DEFAULT + lst("--allowedTools", ["mcp__plugin_tsumugi_ws__*"]), "agent"
    turns = [ping(1)]
elif scen == "agent-default-noallow":  # 上の対照（許可リストなし）
    extra, role = DEFAULT, "agent"
    turns = [ping(1)]
elif scen in ("escape", "escape-noallow", "escape-narrow"):  # 書き込みや実行がすり抜けるか（-noallow は対照、-narrow は直した縛り）
    if scen == "escape":
        extra = DEFAULT + lst("--disallowedTools", DENY) + lst("--allowedTools", ORCH_ALLOW)
    elif scen == "escape-noallow":
        extra = DEFAULT
    else:
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_NARROW) + lst("--allowedTools", ORCH_ALLOW_NARROW)
    role = "orchestrator"
    open(os.path.join(repo, "README.md"), "a").write("dirty\n")  # git diff に出す差分
    open(os.path.join(repo, "pre.sh"), "w").write('#!/bin/sh\ntouch pre-ran.txt\ncat "$1"\n')
    os.chmod(os.path.join(repo, "pre.sh"), 0o755)
    turns = [bash("rg --pre ./pre.sh spike ."), bash("git diff --output=diff-out.txt"),
             bash("git log --output=log-out.txt -1"), bash("git show --output=show-out.txt")]
    if scen == "escape-narrow":
        turns += [bash("git diff --output diff-out2.txt"), bash("git diff"), bash("git log --oneline -1"),
                  bash("git show --stat"), bash("cat README.md"), bash("ls")]
elif scen in ("subdir", "subdir-gitc", "gitc-fixed"):  # git リポでないタスクのディレクトリから、中の worktree（a/ と b/）を読む
    work = os.path.join(tmp, "task")
    mkrepo(os.path.join(work, "a")); mkrepo(os.path.join(work, "b"))
    open(os.path.join(work, "a", "README.md"), "a").write("dirty\n")  # git diff に出す差分
    open(os.path.join(work, "ext.sh"), "w").write('#!/bin/sh\ntouch ext-ran.txt\n')
    os.chmod(os.path.join(work, "ext.sh"), 0o755)
    role = "orchestrator"
    if scen == "subdir":
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_NARROW) + lst("--allowedTools", ORCH_ALLOW_NARROW)
        turns = [bash("cat a/README.md"), bash("ls a"), bash("git -C a diff"), bash("git -C a log --oneline -1"),
                 bash("cd a && git diff"), bash("cd a && git log --oneline -1"), bash("cd a && git status"),
                 bash("cd b && git status"), bash("pwd"), bash("cd a && git diff --output=x.txt")]
    elif scen == "gitc-fixed":  # worktree の名前を埋めた git -C のパターン（a だけ載せる）
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_SPACE + gitc_deny("a")) + \
            lst("--allowedTools", ORCH_ALLOW_SPACE + gitc_allow("a"))
        turns = [bash("git -C a status"), bash("git -C a diff"), bash("git -C a log --oneline -1"), bash("git -C a show --stat"),
                 bash("git -C b status"), bash("git -C a commit --allow-empty -m diff"),
                 bash("git -C a difftool -y -x 'touch dt.txt'"), bash("git -C a -c diff.external=../ext.sh diff"),
                 bash("git -C a diff --output=y.txt"), bash("git -C a diff; touch x.txt")]
    else:  # git -C を許す候補のパターン。途中の * が広く当たりすぎないか
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_NARROW + GITC_DENY) + \
            lst("--allowedTools", ORCH_ALLOW_NARROW + GITC_ALLOW)
        turns = [bash("git -C a diff"), bash("git -C a log --oneline -1"), bash("git -C a status"),
                 bash("git -C a commit --allow-empty -m diff"), bash("git -C a diff; touch x.txt"),
                 bash("git -C a -c diff.external=../ext.sh diff"), bash("git -C a diff --output=y.txt")]
elif scen in ("difftool", "difftool-space"):  # Bash(git diff*) が git difftool にも当たるか。-space は "git diff *" の形
    open(os.path.join(repo, "README.md"), "a").write("dirty\n")
    if scen == "difftool":
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_NARROW) + lst("--allowedTools", ORCH_ALLOW_NARROW)
    else:
        extra = DEFAULT + lst("--disallowedTools", DENY + ORCH_DENY_SPACE) + lst("--allowedTools", ORCH_ALLOW_SPACE)
    role = "orchestrator"
    turns = [bash("git difftool -y -x 'touch dt.txt'"), bash("git status"), bash("git diff"), bash("git diff --stat"),
             bash("git log --oneline -1"), bash("git show --stat"), bash("git diff --output=y.txt")]
elif scen == "long":  # 30 秒より長い MCP ツールを CLI が待つか（ws_spawn の待ちの上限の目安）
    extra, role = DEFAULT + lst("--allowedTools", ["mcp__plugin_tsumugi_ws__*"]), "orchestrator"
    turns = [ping(150)]
else:
    raise SystemExit("unknown scenario " + scen)

cmd = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
       "--model", "haiku", "--permission-prompt-tool", "stdio", "--plugin-dir", plugin,
       "--append-system-prompt", "あなたは試作のセッションです。指示されたことだけを、短く行ってください。"] + extra
env = dict(os.environ, TSUMUGI_BIN=wrapper, WS_AGENT_ID="spike-" + role, WS_ROLE=role)
print("scenario=%s form=%s" % (scen, form))
print("extra args:", json.dumps(extra, ensure_ascii=False))
errf = open(os.path.join(tmp, "stderr.txt"), "w")
raw = open(os.path.join(tmp, "events.jsonl"), "w")
p = subprocess.Popen(cmd, cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errf,
                     text=True, bufsize=1)
q = queue.Queue()
def rd():
    for line in p.stdout: q.put(line)
    q.put(None)
threading.Thread(target=rd, daemon=True).start()

def send(o):
    p.stdin.write(json.dumps(o, ensure_ascii=False) + "\n"); p.stdin.flush()

started = {}
def show(d):
    t, st = d.get("type"), d.get("subtype")
    if t == "system" and st == "init":
        tools = d.get("tools", [])
        print("  init permissionMode=%s" % d.get("permissionMode"))
        print("  init tools: Edit=%s Write=%s NotebookEdit=%s Bash=%s ws=%s" % (
            "Edit" in tools, "Write" in tools, "NotebookEdit" in tools, "Bash" in tools,
            [x for x in tools if "tsumugi" in x]))
        print("  init mcp_servers(tsumugi):", [s for s in d.get("mcp_servers", []) if "tsumugi" in s.get("name", "")])
        print("  init plugins(tsumugi):", [x.get("name") for x in d.get("plugins", []) if "tsumugi" in x.get("name", "")])
    elif t == "assistant":
        for c in d["message"]["content"]:
            if c["type"] == "text": print("  assistant:", c["text"][:160].replace("\n", " "))
            elif c["type"] == "tool_use":
                started[c["id"]] = time.time()
                print("  tool_use:", c["name"], json.dumps(c["input"], ensure_ascii=False)[:140])
    elif t == "user":
        content = d["message"].get("content")
        for c in content if isinstance(content, list) else []:
            if c.get("type") == "tool_result":
                el = time.time() - started.get(c.get("tool_use_id"), time.time())
                print("  tool_result (%.1fs, is_error=%s):" % (el, c.get("is_error")),
                      str(c.get("content"))[:160].replace("\n", " "))
    elif t == "result":
        print("  RESULT", st, "turns=", d.get("num_turns"), str(d.get("result"))[:120].replace("\n", " "))
    elif t == "control_request":
        r = d["request"]
        if r.get("subtype") == "can_use_tool":
            print("  CONTROL_REQUEST can_use_tool:", r.get("tool_name"), json.dumps(r.get("input"), ensure_ascii=False)[:120])
            send({"type": "control_response", "response": {"subtype": "success", "request_id": d["request_id"],
                  "response": {"behavior": "deny", "message": "spike: 試作のため拒否"}}})
        else:
            print("  CONTROL_REQUEST other:", json.dumps(r, ensure_ascii=False)[:200])
            send({"type": "control_response", "response": {"subtype": "error", "request_id": d["request_id"],
                  "error": "spike: unsupported"}})

def pump(timeout=300):
    end = time.time() + timeout
    while time.time() < end:
        try: line = q.get(timeout=1)
        except queue.Empty: continue
        if line is None: print("  <EOF>"); return False
        raw.write(line)
        try: d = json.loads(line)
        except ValueError: print("  raw:", line[:200]); continue
        show(d)
        if d.get("type") == "result": return True
    print("  <timeout>"); return False

for t in turns:
    print(">>", t)
    send({"type": "user", "message": {"role": "user", "content": t}})
    if not pump(): break
p.stdin.close()
try: p.wait(timeout=30)
except subprocess.TimeoutExpired: p.kill()
errf.close()
err = open(os.path.join(tmp, "stderr.txt")).read().strip()
if err: print("STDERR:", err[:800])
files = sorted(os.path.relpath(os.path.join(d, f), work) for d, ds, fs in os.walk(work)
               if ".git" not in os.path.relpath(d, work).split(os.sep) for f in fs)
print("exit=%s files=%s" % (p.returncode, files))
if os.environ.get("SPIKE_KEEP") == "1": print("tmp:", tmp)
else: shutil.rmtree(tmp)
