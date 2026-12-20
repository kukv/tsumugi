import json,sys,os
d=json.load(sys.stdin); c=d.get("tool_input",{}).get("command","")
open(os.path.join(os.path.dirname(__file__),"hooklog.txt"),"a").write(f"agent={os.environ.get('WS_AGENT_ID')} cmd={c}\n")
if "git push" in c:
    print(json.dumps({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"my-tmux: エージェントは push できません。push はアプリの『PR を作る』から行います。"}}))
