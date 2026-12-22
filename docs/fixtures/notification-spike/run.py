# 許可確認の取り下げ（control_cancel_request）と、2 件の許可確認の届き方を、本物の claude で確かめる試作。
# usage: python3 -I run.py
# 一時ディレクトリに使い捨ての git リポを作り、そこで claude を 3 回起動する（1 中断、2a Bash を 2 つ、2b Read を 2 つ）。
import json, os, queue, shutil, subprocess, tempfile, threading, time

tmp = os.path.realpath(tempfile.mkdtemp(prefix="tsumugi-spike-"))
repo = os.path.join(tmp, "repo")
os.makedirs(repo)
open(os.path.join(repo, "README.md"), "w").write("spike\n")
for c in (["git", "init", "-q"], ["git", "add", "."],
          ["git", "-c", "user.name=spike", "-c", "user.email=spike@example.invalid", "commit", "-qm", "init"]):
    subprocess.run(c, cwd=repo, check=True)

class Claude:
    def __init__(self, label):
        print("== " + label)
        self.p = subprocess.Popen(
            ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
             "--permission-prompt-tool", "stdio", "--permission-mode", "default", "--model", "haiku",
             "--no-session-persistence"],
            cwd=repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.start = time.time()
        self.lines = queue.Queue()
        threading.Thread(target=lambda: [self.lines.put(l) for l in self.p.stdout], daemon=True).start()

    def show(self, mark, d):
        # 会話と control の行だけ中身を出す。system の行は環境（道具や MCP の一覧）を含むので種類だけにする
        t = d.get("type")
        if t in ("assistant", "user"):
            content = d["message"]["content"]
            if isinstance(content, list): content = [b for b in content if b["type"] != "thinking"]
            d = {"type": t, "message": {"content": content}}
        elif t == "result": d = {k: d.get(k) for k in ("type", "subtype", "is_error", "result", "terminal_reason")}
        elif not t.startswith("control_"): d = {"type": t, "subtype": d.get("subtype")}
        s = json.dumps(d, ensure_ascii=False).replace(tmp, "<tmp>").replace(os.path.expanduser("~"), "<home>")
        print("%6.2fs %s %s" % (time.time() - self.start, mark, s), flush=True)

    def send(self, d):
        self.show(">>", d)
        self.p.stdin.write(json.dumps(d, ensure_ascii=False) + "\n")
        self.p.stdin.flush()

    def read(self, stop, seconds):
        """stop が真になる行か、seconds 秒まで読む。読んだ行を返す。"""
        got, end = [], time.time() + seconds
        while time.time() < end:
            try: d = json.loads(self.lines.get(timeout=max(0.01, end - time.time())))
            except queue.Empty: break
            self.show("<<", d)
            got.append(d)
            if stop(d): break
        return got

    def allow(self, req):
        self.send({"type": "control_response", "response": {"subtype": "success", "request_id": req["request_id"],
                   "response": {"behavior": "allow", "updatedInput": req["request"]["input"]}}})

    def close(self):
        self.p.stdin.close()
        try: self.p.wait(timeout=30)
        except subprocess.TimeoutExpired: self.p.kill()

def user(text): return {"type": "user", "message": {"role": "user", "content": text}}
def is_ask(d): return d.get("type") == "control_request" and d["request"].get("subtype") == "can_use_tool"
def is_result(d): return d.get("type") == "result"
def never(d): return False

def two_tools(label, prompt):
    c = Claude(label)
    c.send(user(prompt))
    asks = [d for d in c.read(lambda d: is_ask(d) or is_result(d), 90) if is_ask(d)]
    print("-- 1 件目に答えずに 15 秒読む")
    asks += [d for d in c.read(never, 15) if is_ask(d)]
    print("-- 答えないあいだに届いた can_use_tool: %d 件" % len(asks))
    done = False
    while asks and not done:
        c.allow(asks.pop(0))
        got = c.read(lambda d: is_result(d) or is_ask(d), 5 if asks else 60)
        asks += [d for d in got if is_ask(d)]
        done = any(is_result(d) for d in got)
    c.close()

try:
    c = Claude("1. 許可を待っているあいだに interrupt を送る")
    c.send(user("Bash で `touch a.txt` を 1 回だけ実行して。"))
    if any(is_ask(d) for d in c.read(is_ask, 90)):
        c.read(never, 3)
        c.send({"type": "control_request", "request_id": "int-1", "request": {"subtype": "interrupt"}})
        c.read(is_result, 30)
        print("-- result のあと 8 秒読む")
        c.read(never, 8)
    c.close()

    two_tools("2a. 1 回の応答で、確認の要る Bash を 2 つ呼ばせる",
              "1 回の応答の中で Bash を 2 つ並列に呼んで。1 つ目は `touch b.txt`、2 つ目は `touch c.txt`。"
              "2 つを 1 つのコマンドにまとめず、1 つ目の結果を待たないで。")
    for n in ("d.txt", "e.txt"): open(os.path.join(tmp, n), "w").write(n + "\n")
    two_tools("2b. 1 回の応答で、確認の要る Read（リポの外のファイル）を 2 つ呼ばせる",
              "1 回の応答の中で Read を 2 つ並列に呼んで。1 つ目は %s/d.txt、2 つ目は %s/e.txt。"
              "1 つ目の結果を待たないで。" % (tmp, tmp))
finally:
    shutil.rmtree(tmp)
