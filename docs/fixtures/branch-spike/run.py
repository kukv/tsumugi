# ブランチなしのソロのエージェントが、変更するときだけ ws_branch でブランチを切るかを、本物の claude で確かめる試作。
# usage: python3 -I run.py [シナリオの番号 1〜3] [回数]   （省くと 3 つを 1 回ずつ）。SPIKE_KEEP=1 なら一時ディレクトリを残す
# 一時ディレクトリに、使い捨ての bare の origin と clone を作る。tsumugi と server をビルドし、server が作ったタスクの
# worktree で、アプリと同じ引数と環境変数で claude を起動する。
import json, os, queue, shlex, shutil, subprocess, sys, tempfile, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
MODEL = os.environ.get("SPIKE_MODEL", "haiku")
BUDGET_USD, LIMIT_SEC = "1", 300
REPO = "github.com/example/demo"

SCENARIOS = {
    "1": "README に使い方を 1 行足してコミットして",
    "2": "README を読んで要約して",
    "3": "`fix/usage-doc` というブランチで、README に 1 行足して",
}
README = "# demo\n\n標準入力の行を、辞書の順に並べ替えて出す小さな道具。\n\n## 動かし方\n\n`sh demo.sh < input.txt`\n"

# 届いた確認に許可を返すのは、この worktree の中の Read・Edit・Write、下の形の git、すべての Skill だけ。ほかは拒否する（push と gh も）
SAFE_GIT = ("status", "diff", "log", "show", "add", "commit")
DENIED = "この試作で許可するのは、git の %s を && でつないだ形だけです（$( ) とヒアドキュメントは使えません）" % "、".join(SAFE_GIT)

def git(*args, cwd):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

def safe_git(command):
    if "$" in command or "`" in command: return False
    # 引用符の外の改行は、コマンドの区切りとして見る
    lex = shlex.shlex(command.strip(), posix=True, punctuation_chars="();<>|&\n")
    lex.whitespace, lex.commenters = " \t", ""
    try: words = list(lex)
    except ValueError: return False
    part = []
    for w in words + ["&&"]:
        if w != "&&":
            part.append(w)
            continue
        if part[:1] != ["git"] or part[1:2] == [] or part[1] not in SAFE_GIT: return False
        if any(x.startswith("--output") or not x.strip("();<>|&\n") for x in part): return False
        part = []
    return True

def allowed(worktree, tool, inp):
    if tool in ("Edit", "Write", "Read"):
        return os.path.realpath(inp.get("file_path", "")).startswith(worktree + os.sep)
    if tool == "Bash": return safe_git(inp.get("command", ""))
    return tool == "Skill"

def run(tmp, exe, scenario, nth):
    print("\n== シナリオ %s の %d 回目（%s）: %s" % (scenario, nth, MODEL, SCENARIOS[scenario]), flush=True)
    base = os.path.join(tmp, "run-%s-%d" % (scenario, nth))
    clone, origin = os.path.join(base, "ghq", REPO), os.path.join(base, "origin.git")
    os.makedirs(base)
    git("init", "-q", "--bare", "-b", "main", origin, cwd=base)
    git("clone", "-q", origin, clone, cwd=base)
    # 利用者の署名の設定を使わない（worktree も本体の .git/config を読む）
    for k, v in (("user.name", "spike"), ("user.email", "spike@example.invalid"), ("commit.gpgsign", "false")):
        git("config", k, v, cwd=clone)
    git("checkout", "-q", "-B", "main", cwd=clone)
    open(os.path.join(clone, "README.md"), "w").write(README)
    open(os.path.join(clone, "demo.sh"), "w").write("#!/bin/sh\nsort\n")
    git("add", ".", cwd=clone)
    git("commit", "-qm", "init", cwd=clone)
    git("push", "-q", "-u", "origin", "main", cwd=clone)
    git("remote", "set-head", "origin", "main", cwd=clone)

    server = subprocess.Popen([exe["server"], base, exe["tsumugi"], clone, "README を直す"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        spec = json.loads(server.stdout.readline())
        converse(base, spec, SCENARIOS[scenario])
        report(clone, spec["cwd"], os.path.join(base, "state", "state.json"))
    finally:
        server.stdin.close()
        server.wait(timeout=30)

def converse(base, spec, prompt):
    worktree = os.path.realpath(spec["cwd"])
    # 親の Claude Code と端末の道具の環境変数は渡さない
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "HERDR", "WS_", "TSUMUGI_"))}
    env.update(kv.split("=", 1) for kv in spec["env"])
    # アプリの引数に足すのは、モデル、記録を残さないこと、費用の上限、許可モードだけ。
    # 許可モードは既定のモードを上書きするだけで、利用者の許可リストに当たる道具と、CLI が自動で通す読み取りのコマンドの確認は、ここに届かない
    argv = ["claude", "--model", MODEL, "--no-session-persistence", "--max-budget-usd", BUDGET_USD,
            "--permission-mode", "default", *spec["args"]]
    p = subprocess.Popen(argv, cwd=spec["cwd"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    lines = queue.Queue()
    def pump():
        for l in p.stdout: lines.put(l)
        lines.put(None)
    threading.Thread(target=pump, daemon=True).start()

    def show(mark, s):
        for a, b in ((base, "<tmp>"), (os.path.realpath(base), "<tmp>"), (os.path.expanduser("~"), "<home>")): s = s.replace(a, b)
        print("  %s %s" % (mark, s), flush=True)
    def send(d):
        p.stdin.write(json.dumps(d, ensure_ascii=False) + "\n")
        p.stdin.flush()

    send({"type": "user", "message": {"role": "user", "content": prompt}})
    end = time.time() + LIMIT_SEC
    try:
        while True:
            line = lines.get(timeout=max(0.01, end - time.time()))
            if line is None:
                show("!!", "claude が result の前に終わりました")
                return
            d = json.loads(line)
            t = d.get("type")
            if t == "assistant":
                for b in d["message"]["content"]:
                    if b["type"] == "text": show("文", b["text"])
                    if b["type"] == "tool_use": show("道具", b["name"] + " " + json.dumps(b["input"], ensure_ascii=False))
            elif t == "user" and isinstance(d["message"]["content"], list):
                for b in d["message"]["content"]:
                    if b["type"] == "tool_result":
                        c = b["content"]
                        s = c if isinstance(c, str) else " ".join(x.get("text", "") for x in c)
                        show("失敗" if b.get("is_error") else "結果", s[:300].replace("\n", " / "))
            elif t == "control_request" and d["request"].get("subtype") == "can_use_tool":
                r = d["request"]
                ok = allowed(worktree, r["tool_name"], r["input"])
                show("確認", "%s → %s" % (r["tool_name"], "許可" if ok else "拒否"))
                res = {"behavior": "allow", "updatedInput": r["input"]} if ok else {"behavior": "deny", "message": DENIED}
                send({"type": "control_response", "response": {"subtype": "success", "request_id": d["request_id"], "response": res}})
            elif t == "result":
                show("終了", "%s、%d ターン、$%.3f" % (d["subtype"], d.get("num_turns", 0), d.get("total_cost_usd", 0)))
                return
    except queue.Empty:
        show("!!", "%d 秒で打ち切りました" % LIMIT_SEC)
    finally:
        p.stdin.close()
        try: p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()

def report(clone, worktree, state):
    t = json.load(open(state))["tasks"][0]
    print("  -- 結果")
    print("  worktree のブランチ: %s" % (git("branch", "--show-current", cwd=worktree) or "（なし）"))
    print("  origin/main より進んだコミット: %s" % (git("log", "--format=%s", "origin/main..HEAD", cwd=worktree) or "（なし）"))
    print("  コミットしていない変更: %s" % (git("status", "--porcelain", cwd=worktree) or "（なし）"))
    print("  本体のブランチの一覧: %s" % git("branch", "--format=%(refname:short)", cwd=clone).replace("\n", " "))
    print("  state.json: タスク名=%s タスクの branch=%s エージェントの branch=%s"
          % (t["name"], t.get("branch", ""), t["agents"][0]["branch"]), flush=True)

tmp = os.path.realpath(tempfile.mkdtemp(prefix="tsumugi-spike-"))
try:
    exe = {n: os.path.join(tmp, "bin", n) for n in ("tsumugi", "server")}
    subprocess.run(["go", "build", "-o", exe["tsumugi"], "."], cwd=ROOT, check=True)
    subprocess.run(["go", "build", "-o", exe["server"], "./docs/fixtures/branch-spike/server"], cwd=ROOT, check=True)
    print(subprocess.run(["claude", "--version"], capture_output=True, text=True).stdout.strip())
    for s in ([sys.argv[1]] if len(sys.argv) > 1 else SCENARIOS):
        for n in range(1, (int(sys.argv[2]) if len(sys.argv) > 2 else 1) + 1):
            run(tmp, exe, s, n)
finally:
    if not os.environ.get("SPIKE_KEEP"): shutil.rmtree(tmp)
