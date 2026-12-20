import json, subprocess, sys, threading, time, queue
# usage: drive.py <cwd> <scenario>
cwd, scen = sys.argv[1], sys.argv[2]
cmd = ["claude","-p","--input-format","stream-json","--output-format","stream-json","--verbose",
       "--model","haiku","--permission-prompts","host","--permission-mode","default","--permission-prompt-tool","stdio"]
p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
q = queue.Queue()
def rd():
    for line in p.stdout: q.put(line)
    q.put(None)
threading.Thread(target=rd, daemon=True).start()
def send(o): p.stdin.write(json.dumps(o, ensure_ascii=False)+"\n"); p.stdin.flush(); print(">>", json.dumps(o, ensure_ascii=False)[:200])
def user(t): send({"type":"user","message":{"role":"user","content":t}})
def show(d):
    t=d.get("type"); st=d.get("subtype")
    if t=="assistant":
        for c in d["message"]["content"]:
            if c["type"]=="text": print("  assistant:", c["text"][:160].replace("\n"," "))
            elif c["type"]=="tool_use": print("  tool_use:", c["name"], json.dumps(c["input"],ensure_ascii=False)[:120])
    elif t=="user":
        for c in d["message"].get("content",[]) if isinstance(d["message"].get("content"),list) else []:
            if c.get("type")=="tool_result": print("  tool_result:", str(c.get("content"))[:120].replace("\n"," "))
    elif t=="result": print("  RESULT", st, "turns=",d.get("num_turns"), "session=",d.get("session_id"), str(d.get("result"))[:100])
    elif t=="system" and st=="init": print("  init session=", d.get("session_id"), "permissionMode=", d.get("permissionMode"), "sandbox=",d.get("sandbox_enabled"))
    elif t=="control_request": print("  CONTROL_REQUEST", json.dumps(d,ensure_ascii=False)[:400])
    elif t=="control_response": print("  CONTROL_RESPONSE", json.dumps(d,ensure_ascii=False)[:300])
    else: print("  ", t, st)
def pump(until_result=True, timeout=90, on=None):
    end=time.time()+timeout
    while time.time()<end:
        try: line=q.get(timeout=1)
        except queue.Empty: continue
        if line is None: print("  <EOF>"); return "eof"
        try: d=json.loads(line)
        except Exception: print("  raw:", line[:200]); continue
        show(d)
        if on: on(d)
        if until_result and d.get("type")=="result": return d
    print("  <timeout>"); return None
def allow(d):
    if d.get("type")=="control_request" and d["request"].get("subtype")=="can_use_tool":
        send({"type":"control_response","response":{"subtype":"success","request_id":d["request_id"],
              "response":{"behavior":"allow","updatedInput":d["request"]["input"]}}})
if scen=="basic":
    user("Bashツールで `touch spike_ok.txt` を実行して。終わったら『done』とだけ返して")
    pump(on=allow)
    user("さっき作ったファイル名を答えて")
    pump(on=allow)
elif scen=="interrupt":
    user("Bashツールで `sleep 20 && echo finished` を実行して")
    pump(until_result=False, timeout=12, on=allow)
    send({"type":"control_request","request_id":"int1","request":{"subtype":"interrupt"}})
    pump(timeout=30)
    user("直前に何を頼まれていて、それは完了した？一文で")
    pump(on=allow)
p.stdin.close()
try: p.wait(timeout=20)
except Exception: p.kill()
err=p.stderr.read()
if err.strip(): print("STDERR:", err[:600])
