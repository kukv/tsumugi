# --resume に渡した --append-system-prompt が、前回でなく新しい値で効くかを、本物の claude で確かめる試作。
# usage: python3 -I run.py
# mktemp -d 相当の一時ディレクトリに git リポを作り、そこで claude を 2 回起動する（1 回目 りんご、2 回目 --resume で みかん）。
import json, os, shutil, subprocess, tempfile

tmp = tempfile.mkdtemp(prefix="tsumugi-spike-")
repo = os.path.join(tmp, "repo")
os.makedirs(repo)
open(os.path.join(repo, "README.md"), "w").write("spike\n")
for c in (["git", "init", "-q"], ["git", "add", "."],
          ["git", "-c", "user.name=spike", "-c", "user.email=spike@example.invalid", "commit", "-qm", "init"]):
    subprocess.run(c, cwd=repo, check=True)

def run(label, word, msg, resume=None):
    cmd = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
           "--model", "haiku", "--append-system-prompt", "合言葉は " + word]
    if resume: cmd += ["--resume", resume]
    print("== %s: %s" % (label, " ".join(cmd[cmd.index("--append-system-prompt"):])))
    p = subprocess.Popen(cmd, cwd=repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": msg}}, ensure_ascii=False) + "\n")
    p.stdin.flush()
    sid = None
    for line in p.stdout:
        d = json.loads(line)
        if d.get("type") == "system" and d.get("subtype") == "init":
            sid = d["session_id"]; print("  init session_id=%s" % sid)
        elif d.get("type") == "assistant":
            for c in d["message"]["content"]:
                if c["type"] == "text": print("  assistant:", c["text"].replace("\n", " "))
        elif d.get("type") == "result":
            print("  RESULT", d.get("subtype"), "session_id=%s" % d.get("session_id"), str(d.get("result")).replace("\n", " "))
            break
    p.stdin.close()
    try: p.wait(timeout=30)
    except subprocess.TimeoutExpired: p.kill()
    return sid

sid = run("1 回目", "りんご", "こんにちは。短く挨拶して。")
run("2 回目 (--resume)", "みかん", "合言葉は？", resume=sid)
shutil.rmtree(tmp)
