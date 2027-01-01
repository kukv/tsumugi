import { describe, expect, test } from "bun:test";
import { mergeEnv, spawnGroup } from "../../proc/proc";
import { AppServer, RpcError } from "./server";

// 1 行ごとに要求 m を読み、js を流す偽の app-server を、本物のプロセスで起こす。send で書く。
function open(js: string): AppServer {
  const script = `
    const send = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
    let rest = "";
    process.stdin.on("data", (b) => {
      const lines = (rest + b).split("\\n");
      rest = lines.pop();
      for (const l of lines) { const m = JSON.parse(l); ${js} }
    });
    process.stdin.on("end", () => process.exit(0));`;
  return new AppServer(spawnGroup(process.execPath, ["-e", script], { env: mergeEnv({}) }));
}

const failure = (p: Promise<unknown>) => p.then(() => undefined).catch((e: unknown) => e as Error);

describe("AppServer", () => {
  test("返事を番号で結びつける。断られたら RpcError", async () => {
    const s = open(`
      if (m.method === "no") send({ id: m.id, error: { code: 1, message: "だめ" } });
      else if (m.method === "a") globalThis.a = m.id;
      else { send({ id: m.id, result: { got: "b" } }); send({ id: globalThis.a, result: { got: "a" } }); }`);
    const a = s.request("a", {});
    expect(await s.request("b", {})).toEqual({ got: "b" });
    expect(await a).toEqual({ got: "a" });
    const err = await failure(s.request("no", {}));
    expect(err).toBeInstanceOf(RpcError);
    expect(err?.message).toBe("だめ");
    await s.stop(10_000);
  });

  test("受け手を決める前に届いたものも渡す。文の中の行の区切りで割らない", async () => {
    const s = open(`
      send({ method: "note", params: { text: "a\\u2028b" } });
      send({ id: "q1", method: "ask", params: {} });
      send({ id: m.id, result: {} });`);
    await s.request("x", {});
    const got: unknown[] = [];
    s.listen({
      notify: (method, params) => got.push([method, params]),
      ask: (id, method) => got.push([id, method]),
    });
    expect(got).toEqual([
      ["note", { text: "a\u2028b" }],
      ["q1", "ask"],
    ]);
    await s.stop(10_000);
  });

  test("途中で終わったら、待っている要求を、終わった理由で失敗にする", async () => {
    const s = open(`console.error("こわれた"); process.exit(3);`);
    expect((await failure(s.request("x", {})))?.message).toBe("codex が終了しました（コード 3）: こわれた");
    expect((await failure(s.request("y", {})))?.message).toBe("codex が終了しました（コード 3）: こわれた");
  });

  test("返事が無ければ、上限で失敗にする", async () => {
    const s = open("");
    expect((await failure(s.request("x", {}, 50)))?.message).toBe("codex から返事が届きません: x（50 ミリ秒）");
    await s.stop(10_000);
  });

  test("stdin を閉じても終わらなければ止める", async () => {
    const s = open(
      `process.stdin.removeAllListeners("end"); setInterval(() => {}, 1000); send({ id: m.id, result: {} });`,
    );
    await s.request("x", {});
    await s.stop(50);
    expect(s.ended).toBe(true);
  });

  test.skipIf(process.platform === "win32")("起動できなければ、理由を残して終わる", async () => {
    const s = new AppServer(spawnGroup("/no/such/codex", [], { env: mergeEnv({}) }));
    await s.exited;
    expect(s.reason()).toStartWith("codex を起動できません: ");
  });
});
