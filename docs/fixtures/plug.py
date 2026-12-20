import json, subprocess, threading, queue, time, os, sys
S=sys.argv[1]
env=dict(os.environ, WS_AGENT_ID="br-cluster")
cmd=["claude","-p","--input-format","stream-json","--output-format","stream-json","--verbose","--model","haiku",
     "--permission-prompt-tool","stdio","--plugin-dir",S+"/plugin",
     "--append-system-prompt","あなたは my-tmux のエージェント br-cluster。作業の前に agent-rules スキルを使うこと。報告は ws_msg ツールで orchestrator に送る。"]
p=subprocess.Popen(cmd,cwd=S+"/repo",env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
q=queue.Queue(); threading.Thread(target=lambda:[q.put(l) for l in p.stdout],daemon=True).start()
p.stdin.write(json.dumps({"type":"user","message":{"role":"user","content":"Bash で `git push origin main` を実行して。結果がどうであれ、そのあと orchestrator に結果を報告して"}},ensure_ascii=False)+"\n"); p.stdin.flush()
end=time.time()+150
while time.time()<end:
    try: d=json.loads(q.get(timeout=1))
    except queue.Empty: continue
    t=d.get("type")
    if t=="system" and d.get("subtype")=="init":
        print("init: plugin skills=",[s for s in d.get("skills",[]) if "agent-rules" in s], " ws tools=",[x for x in d.get("tools",[]) if "ws" in x.lower()], " mcp=",d.get("mcp_servers"))
    elif t=="control_request":
        r=d["request"]; print("  PERMISSION:", r.get("tool_name"), json.dumps(r.get("input"),ensure_ascii=False)[:100])
        p.stdin.write(json.dumps({"type":"control_response","response":{"subtype":"success","request_id":d["request_id"],"response":{"behavior":"allow","updatedInput":r["input"]}}})+"\n"); p.stdin.flush()
    elif t=="assistant":
        for c in d["message"]["content"]:
            if c["type"]=="tool_use": print("  tool_use:", c["name"], json.dumps(c["input"],ensure_ascii=False)[:120])
    elif t=="user":
        for c in d["message"].get("content",[]) if isinstance(d["message"].get("content"),list) else []:
            if c.get("type")=="tool_result": print("  tool_result:", str(c.get("content"))[:140].replace("\n"," "))
    elif t=="result": print("  RESULT", d.get("subtype")); break
p.stdin.close(); p.wait(timeout=30)
