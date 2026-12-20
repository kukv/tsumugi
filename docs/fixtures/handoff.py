import sys
sys.argv=[sys.argv[0],sys.argv[1]]
exec(open("bin/resume.py").read().split("A,qa=start()")[0])
A,qa=start()
sid=ask(A,qa,"合言葉は『りんご』。覚えたら『ok』とだけ返して","A")["session_id"]
A.stdin.close(); A.wait(timeout=30)
oneshot(sid,"合言葉を『ぶどう』に変える。『ok』とだけ返して","B(Aを止めてからターミナル側)")
C,qc=start(["--resume",sid])
ask(C,qc,"合言葉は？単語だけで","C(アプリに戻る)")
C.stdin.close(); C.wait(timeout=30)
