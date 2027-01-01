// 一時の確かめ(マージ前に消す)。app-server が、返事の遅い dynamicTools を自分の時間切れで打ち切るかを見る。
// 接続先は手元の偽の API で、CODEX_HOME も一時のもの。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { mergeEnv, spawnGroup } from "../src/infra/proc/proc";
import { bodyOf, type Json, listen, modelNames, record } from "./codex-common";

const waits = (process.argv[2] ?? "90,1860").split(",").map(Number);
const base = realpathSync(mkdtempSync(path.join(tmpdir(), "tcw-")));

async function probe(model: string, seconds: number): Promise<boolean> {
  const tag = `${model}/${seconds}s`;
  const t0 = Date.now();
  const say = (s: string) => console.log(`[${tag}] +${Math.round((Date.now() - t0) / 1000)}s ${s}`);
  const dir = path.join(base, `${model}-${seconds}`);
  mkdirSync(path.join(dir, "home"), { recursive: true });
  mkdirSync(path.join(dir, "wt"));
  let n = 0;
  let final = "";
  const seen = new Set<string>();
  const api = createServer((req, res) => {
    void (async () => {
      const text = await bodyOf(req);
      if (req.method !== "POST" || !(req.url ?? "").includes("/responses")) {
        res.writeHead(404).end("{}");
        return;
      }
      n++;
      const body = record(JSON.parse(text));
      const input = (Array.isArray(body["input"]) ? body["input"] : []).map(record);
      const tools = JSON.stringify([body["tools"], ...input.map((i) => i["tools"])]);
      if (n === 1) say(`道具の説明: ${/"description":"[^"]*yield_time_ms(?:[^"\\]|\\.)*"/.exec(tools)?.[0].slice(0, 3000) ?? "なし"}`);
      const outs = input.filter((i) => String(i["type"]).endsWith("_output"));
      for (const o of outs) {
        const key = JSON.stringify(o).slice(0, 600);
        if (!seen.has(key)) say(`道具の結果: ${key}`);
        seen.add(key);
      }
      const last = JSON.stringify(outs.at(-1) ?? "");
      const cell = /running with cell ID ([\w-]+)/.exec(last)?.[1];
      const id = `call_${n}`;
      let item: Json;
      if (outs.length === 0 && /"name":"exec"/.test(tools)) {
        item = {
          type: "custom_tool_call", id: `ct_${id}`, call_id: id, name: "exec",
          input: "text(JSON.stringify(await tools.ws_wait({ to: 'x' })));",
        };
      } else if (outs.length === 0) {
        item = { type: "function_call", id: `fc_${id}`, call_id: id, name: "ws_wait", arguments: '{"to":"x"}' };
      } else if (cell !== undefined) {
        item = {
          type: "function_call", id: `fc_${id}`, call_id: id, name: "wait",
          arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 300000 }),
        };
      } else {
        final = last;
        item = {
          type: "message", id: `msg_${n}`, role: "assistant",
          content: [{ type: "output_text", text: "done", annotations: [] }],
        };
      }
      const rid = `resp_${n}`;
      const usage = {
        input_tokens: 10, input_tokens_details: { cached_tokens: 0 },
        output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 11,
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of [
        { type: "response.created", response: { id: rid } },
        { type: "response.output_item.added", output_index: 0, item },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: rid, usage } },
      ])
        res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    })().catch((e: unknown) => {
      say(`偽の API の失敗: ${String(e)}`);
      res.destroy();
    });
  });
  await listen(api, 0);
  const port = (api.address() as AddressInfo).port;
  writeFileSync(
    path.join(dir, "home", "config.toml"),
    `model = "${model}"\nmodel_provider = "probe"\n[model_providers.probe]\nname = "probe"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nenv_key = "PROBE_KEY"\n`,
  );
  const env: Record<string, string> = { CODEX_HOME: path.join(dir, "home"), PROBE_KEY: "not-a-real-key" };
  for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";
  const p = spawnGroup("codex", ["app-server"], { cwd: path.join(dir, "wt"), env: mergeEnv(env) });
  const send = (v: Json) => p.stdin.write(`${JSON.stringify(v)}\n`);
  const waiting = new Map<number, (m: Json) => void>();
  const done = Promise.withResolvers<string>();
  createInterface({ input: p.stderr }).on("line", (l) => say(`stderr ${l.slice(0, 300)}`));
  createInterface({ input: p.stdout }).on("line", (l) => {
    const m = record(JSON.parse(l));
    const method = m["method"];
    if (typeof method !== "string") return waiting.get(Number(m["id"]))?.(m);
    if (method === "item/tool/call") {
      say("道具が呼ばれた");
      setTimeout(() => {
        say("道具の返事を返す");
        send({ id: m["id"], result: { contentItems: [{ type: "inputText", text: "LATE-OK" }], success: true } });
      }, seconds * 1000);
    } else if (/^(turn\/|serverRequest|error)/.test(method)) {
      say(`${method} ${JSON.stringify(m["params"]).slice(0, 300)}`);
      if (method === "turn/completed") done.resolve(String(record(record(m["params"])["turn"])["status"]));
    }
  });
  p.on("exit", () => done.resolve("app-server が終わった"));
  let last = 0;
  const ask = (method: string, params: Json) =>
    new Promise<Json>((resolve) => {
      const id = ++last;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  await ask("initialize", { clientInfo: { name: "probe", version: "0" }, capabilities: { experimentalApi: true } });
  send({ method: "initialized" });
  const tool = {
    type: "function", name: "ws_wait", description: "probe",
    inputSchema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
  };
  const th = await ask("thread/start", { cwd: path.join(dir, "wt"), model, modelProvider: "probe", dynamicTools: [tool] });
  const threadId = record(record(th["result"])["thread"])["id"];
  say(`thread ${JSON.stringify(th["error"] ?? threadId)}`);
  await ask("turn/start", { threadId, input: [{ type: "text", text: "go", text_elements: [] }] });
  const limit = setTimeout(() => done.resolve("終わらない"), (seconds + 400) * 1000);
  const status = await done.promise;
  clearTimeout(limit);
  p.kill("SIGKILL");
  api.close();
  api.closeAllConnections();
  const ok = status === "completed" && final.includes("LATE-OK");
  say(`${ok ? "PASS" : "FAIL"} ${status} ${final.slice(0, 300)}`);
  return ok;
}

const results = await Promise.all(modelNames.flatMap((m) => waits.map((s) => probe(m, s))));
rmSync(base, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
