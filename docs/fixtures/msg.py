import json, subprocess, threading, queue, time, os
env=dict(os.environ, PATH=os.path.abspath("bin")+":"+os.environ["PATH"])
cmd=["claude","-p","--input-format","stream-json","--output-format","stream-json","--verbose","--model","haiku","--permission-mode","default","--permission-prompt-tool","stdio","--allowedTools","Bash(ws *)",
     "--append-system-prompt","あなたはエージェント br-cluster。オーケストレーターへの報告は必ず Bash で `ws msg orchestrator \"本文\"` を実行して行う。"]
p=subprocess.Popen(cmd,cwd="work",env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
q=queue.Queue(); threading.Thread(target=lambda:[q.put(l) for l in p.stdout],daemon=True).start()
def user(t): p.stdin.write(json.dumps({"type":"user","message":{"role":"user","content":t}},ensure_ascii=False)+"\n"); p.stdin.flush(); print(">>",t)
user("Bashで `sleep 8` を実行し、終わったらオーケストレーターに『sleep完了』と報告して")
time.sleep(4)
user("（オーケストレーターより）追加: 報告の最後に『追伸』と付けて")
results=0; end=time.time()+150
while time.time()<end and results<2:
    try: d=json.loads(q.get(timeout=1))
    except queue.Empty: continue
    t=d.get("type")
    if t=="control_request": print("  PERMISSION ASKED:", d["request"].get("tool_name"), json.dumps(d["request"].get("input"),ensure_ascii=False)[:100]); p.stdin.write(json.dumps({"type":"control_response","response":{"subtype":"success","request_id":d["request_id"],"response":{"behavior":"allow","updatedInput":d["request"]["input"]}}})+"\n"); p.stdin.flush()
    elif t=="assistant":
        for c in d["message"]["content"]:
            if c["type"]=="tool_use": print("  tool_use:", json.dumps(c["input"],ensure_ascii=False)[:120])
    elif t=="result": results+=1; print("  RESULT", d.get("subtype"), str(d.get("result"))[:100])
p.stdin.close(); p.wait(timeout=30)
