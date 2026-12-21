# 試作の MCP サーバー（stdio）。ws_ping だけを持つ。
# TSUMUGI_BIN の指すラッパーから `python3 -I mcp.py` で起動される。
import json, os, sys, time

def out(o):
    sys.stdout.write(json.dumps(o, ensure_ascii=False) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    m = json.loads(line)
    i = m.get("id")
    meth = m.get("method")
    if meth == "initialize":
        out({"jsonrpc": "2.0", "id": i, "result": {
            "protocolVersion": m["params"].get("protocolVersion", "2025-06-18"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "ws", "version": "0"}}})
    elif meth == "tools/list":
        out({"jsonrpc": "2.0", "id": i, "result": {"tools": [{
            "name": "ws_ping",
            "description": "指定の秒数（既定 30 秒）待ってから、呼び出し元のエージェント ID を返す",
            "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number"}}}}]}})
    elif meth == "tools/call":
        sec = m["params"].get("arguments", {}).get("seconds", 30)
        time.sleep(sec)
        text = "agent=%s wrapper_args=%s slept=%s" % (
            os.environ.get("WS_AGENT_ID"), os.environ.get("SPIKE_WRAPPER_ARGS"), sec)
        out({"jsonrpc": "2.0", "id": i, "result": {"content": [{"type": "text", "text": text}]}})
    elif i is not None:
        out({"jsonrpc": "2.0", "id": i, "result": {}})
