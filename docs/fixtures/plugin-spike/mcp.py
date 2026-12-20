import json,sys,os
log=os.path.join(os.path.dirname(os.path.abspath(__file__)),"mcplog.txt")
def out(o): sys.stdout.write(json.dumps(o,ensure_ascii=False)+"\n"); sys.stdout.flush()
for line in sys.stdin:
    m=json.loads(line); i=m.get("id"); meth=m.get("method")
    if meth=="initialize": out({"jsonrpc":"2.0","id":i,"result":{"protocolVersion":m["params"].get("protocolVersion","2025-06-18"),"capabilities":{"tools":{}},"serverInfo":{"name":"ws","version":"0"}}})
    elif meth=="tools/list": out({"jsonrpc":"2.0","id":i,"result":{"tools":[{"name":"ws_msg","description":"オーケストレーターなどにメッセージを送る","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"body":{"type":"string"}},"required":["to","body"]}}]}})
    elif meth=="tools/call":
        a=m["params"]["arguments"]; open(log,"a").write(f"from={os.environ.get('WS_AGENT_ID')} to={a['to']} body={a['body']}\n")
        out({"jsonrpc":"2.0","id":i,"result":{"content":[{"type":"text","text":"sent"}]}})
    elif i is not None: out({"jsonrpc":"2.0","id":i,"result":{}})
