import json, subprocess, sys, threading, queue, time
cwd=sys.argv[1]
base=["claude","-p","--input-format","stream-json","--output-format","stream-json","--verbose","--model","haiku","--permission-mode","default","--permission-prompt-tool","stdio"]
def start(extra=[]):
    p=subprocess.Popen(base+extra,cwd=cwd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
    q=queue.Queue(); threading.Thread(target=lambda:[q.put(l) for l in p.stdout],daemon=True).start(); return p,q
def ask(p,q,t,tag):
    p.stdin.write(json.dumps({"type":"user","message":{"role":"user","content":t}},ensure_ascii=False)+"\n"); p.stdin.flush()
    end=time.time()+90
    while time.time()<end:
        try: d=json.loads(q.get(timeout=1))
        except queue.Empty: continue
        if d.get("type")=="result": print(f"[{tag}] {t} -> {d.get('result')!r} session={d.get('session_id')}"); return d
def oneshot(sid,t,tag):
    r=subprocess.run(["claude","-p","--resume",sid,"--model","haiku","--output-format","json",t],cwd=cwd,capture_output=True,text=True,timeout=120)
    try: d=json.loads(r.stdout); print(f"[{tag}] {t} -> {d.get('result')!r} session={d.get('session_id')}")
    except Exception: print(f"[{tag}] raw:", r.stdout[:300], r.stderr[:300])
A,qa=start()
sid=ask(A,qa,"合言葉は『りんご』。覚えたら『ok』とだけ返して","A")["session_id"]
oneshot(sid,"合言葉は？単語だけで","B(並行resume)")
oneshot(sid,"合言葉を『ぶどう』に変える。『ok』とだけ返して","B(並行resume)")
ask(A,qa,"合言葉は？単語だけで","A(生きたまま)")
A.stdin.close(); A.wait(timeout=30)
C,qc=start(["--resume",sid])
ask(C,qc,"合言葉は？単語だけで","C(Aを閉じて再接続)")
C.stdin.close(); C.wait(timeout=30)
