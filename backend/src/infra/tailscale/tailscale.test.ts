import { describe, expect, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import { type Run, Tailscale } from "./tailscale";

const running = {
  BackendState: "Running",
  Self: { DNSName: "my-pc.example.ts.net." },
  CertDomains: ["my-pc.example.ts.net"],
};

// 実機(macOS)の tailscale serve status --json の形
const served = (port: number, proxy: string) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`my-pc.example.ts.net:${port}`]: { Handlers: { "/": { Proxy: proxy } } } },
});

const ours = served(8443, "http://127.0.0.1:47821");

// status と serve の状態を返し、設定を変えるコマンドを記録する偽物
function fake(serve: unknown, status: unknown = running) {
  const changes: string[] = [];
  const run: Run = (args) => {
    const line = args.join(" ");
    const ok = (stdout: string) => Promise.resolve({ code: 0, stdout, stderr: "" });
    if (line === "status --json") return ok(JSON.stringify(status));
    if (line === "serve status --json") return ok(JSON.stringify(serve));
    changes.push(line);
    return ok("");
  };
  return { tailscale: new Tailscale(run), changes };
}

async function thrown(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("投げなかった");
}

describe("expose", () => {
  test("空いていれば足し、この PC の名前を返す", async () => {
    const f = fake({});
    expect(await f.tailscale.expose(8443, 47821)).toBe("my-pc.example.ts.net");
    expect(f.changes).toEqual(["serve --bg --https=8443 http://127.0.0.1:47821"]);
  });

  test("ほかのポートの設定があっても足す", async () => {
    const f = fake(served(443, "http://127.0.0.1:3000"));
    await f.tailscale.expose(8443, 47821);
    expect(f.changes).toHaveLength(1);
  });

  test("すでに同じ設定なら何もしない", async () => {
    const f = fake(ours);
    expect(await f.tailscale.expose(8443, 47821)).toBe("my-pc.example.ts.net");
    expect(f.changes).toEqual([]);
  });

  const others: [string, unknown][] = [
    ["中継先が違う", served(8443, "http://127.0.0.1:3000")],
    ["TCP の中継", { TCP: { 8443: { TCPForward: "127.0.0.1:47821" } } }],
    ["tailnet の外にも公開している", { ...ours, AllowFunnel: { "my-pc.example.ts.net:8443": true } }],
    [
      "ほかの道もある",
      {
        ...ours,
        Web: {
          "my-pc.example.ts.net:8443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:47821" }, "/x": { Path: "/srv" } },
          },
        },
      },
    ],
  ];
  test.each(others)("同じポートをほかの設定が使っていれば断る: %s", async (_name, serve) => {
    const f = fake(serve);
    const e = await thrown(f.tailscale.expose(8443, 47821));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe("いまの状態ではできません: ポート 8443 は、Tailscale の別の公開設定が使っています");
    expect(f.changes).toEqual([]);
  });

  test("つながっていなければ断る", async () => {
    const f = fake({}, { BackendState: "Stopped" });
    const e = await thrown(f.tailscale.expose(8443, 47821));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(
      "いまの状態ではできません: Tailscale につながっていません。Tailscale を起動してログインしてください",
    );
  });

  test("HTTPS の証明書が無効なら、有効にする手順を出す", async () => {
    const f = fake({}, { ...running, CertDomains: null });
    const e = await thrown(f.tailscale.expose(8443, 47821));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(
      "いまの状態ではできません: Tailscale の HTTPS が無効です。Tailscale の管理画面の DNS で、MagicDNS と HTTPS Certificates を有効にしてください",
    );
    expect(f.changes).toEqual([]);
  });
});

describe("unexpose", () => {
  test("自分の分だけを消す", async () => {
    const f = fake(ours);
    await f.tailscale.unexpose(8443, 47821);
    expect(f.changes).toEqual(["serve --https=8443 off"]);
  });

  test.each([
    ["もう無い", {}],
    ["ほかの設定に変わった", served(8443, "http://127.0.0.1:3000")],
  ])("触らない: %s", async (_name, serve) => {
    const f = fake(serve);
    await f.tailscale.unexpose(8443, 47821);
    expect(f.changes).toEqual([]);
  });
});

describe("コマンドの失敗", () => {
  test("tailscale の文を付けて ConflictError にする", async () => {
    const t = new Tailscale(() => Promise.resolve({ code: 1, stdout: "", stderr: "Access denied\n" }));
    const e = await thrown(t.unexpose(8443, 47821));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe("いまの状態ではできません: tailscale serve が失敗しました: Access denied");
  });

  test("取り消しは signal.reason のまま投げる", async () => {
    const reason = new Error("やめた");
    const t = new Tailscale((_args, signal) => Promise.reject(signal.reason));
    expect(await thrown(t.unexpose(8443, 47821, AbortSignal.abort(reason)))).toBe(reason);
  });

  test("読めない出力は投げる", async () => {
    const t = new Tailscale(() => Promise.resolve({ code: 0, stdout: "", stderr: "" }));
    expect((await thrown(t.unexpose(8443, 47821))).message).toStartWith(
      "tailscale serve status --json: 出力を読めません: ",
    );
  });
});
