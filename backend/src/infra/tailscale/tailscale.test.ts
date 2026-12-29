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

const mark = () => Promise.resolve();

async function thrown(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("投げなかった");
}

const withPath = {
  ...ours,
  Web: {
    "my-pc.example.ts.net:8443": {
      Handlers: { "/": { Proxy: "http://127.0.0.1:47821" }, "/x": { Path: "/srv" } },
    },
  },
};

describe("expose", () => {
  test("公開を足す直前に mark を待ち、断るときは呼ばない", async () => {
    const f = fake({});
    const seen: number[] = [];
    await f.tailscale.expose(8443, 47821, async () => void seen.push(f.changes.length));
    expect(seen).toEqual([0]);
    const stopped = fake({}, { BackendState: "Stopped" });
    await thrown(stopped.tailscale.expose(8443, 47821, async () => void seen.push(-1)));
    await thrown(fake(withPath).tailscale.expose(8443, 47821, async () => void seen.push(-1)));
    expect(seen).toEqual([0]);
  });

  test("空いていれば足し、この PC の名前を返す", async () => {
    const f = fake({});
    expect(await f.tailscale.expose(8443, 47821, mark)).toBe("my-pc.example.ts.net");
    expect(f.changes).toEqual(["serve --bg --https=8443 http://127.0.0.1:47821"]);
  });

  test("ほかのポートの設定があっても足す", async () => {
    const f = fake(served(443, "http://127.0.0.1:3000"));
    await f.tailscale.expose(8443, 47821, mark);
    expect(f.changes).toHaveLength(1);
  });

  test("すでに同じ設定なら何もしない", async () => {
    const f = fake(ours);
    expect(await f.tailscale.expose(8443, 47821, mark)).toBe("my-pc.example.ts.net");
    expect(f.changes).toEqual([]);
  });

  const others: [string, unknown][] = [
    ["中継先が違う", served(8443, "http://127.0.0.1:3000")],
    ["TCP の中継", { TCP: { 8443: { TCPForward: "127.0.0.1:47821" } } }],
    ["tailnet の外にも公開している", { ...ours, AllowFunnel: { "my-pc.example.ts.net:8443": true } }],
    ["ほかの道もある", withPath],
  ];
  test.each(others)("同じポートをほかの設定が使っていれば断る: %s", async (_name, serve) => {
    const f = fake(serve);
    const e = await thrown(f.tailscale.expose(8443, 47821, mark));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe("いまの状態ではできません: ポート 8443 は、Tailscale の別の公開設定が使っています");
    expect(f.changes).toEqual([]);
  });

  test("つながっていなければ断る", async () => {
    const f = fake({}, { BackendState: "Stopped" });
    const e = await thrown(f.tailscale.expose(8443, 47821, mark));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(
      "いまの状態ではできません: Tailscale につながっていません。Tailscale を起動してログインしてください",
    );
  });

  test("HTTPS の証明書が無効なら、有効にする手順を出す", async () => {
    const f = fake({}, { ...running, CertDomains: null });
    const e = await thrown(f.tailscale.expose(8443, 47821, mark));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(
      "いまの状態ではできません: Tailscale の HTTPS が無効です。Tailscale の管理画面の DNS で、MagicDNS と HTTPS Certificates を有効にしてください",
    );
    expect(f.changes).toEqual([]);
  });
});

describe("fullName", () => {
  const peers = (...names: unknown[]) => ({
    ...running,
    Peer: Object.fromEntries(names.map((DNSName, i) => [`k${i}`, { DNSName }])),
  });
  const find = (status: unknown) => fake({}, status).tailscale.fullName("win-desktop");

  test("PC の名前だけから、長い名前を引く", async () => {
    const got = find(peers("win-desktop-2.example.ts.net.", "Win-Desktop.example.ts.net.", "nas.example.ts.net."));
    expect(await got).toBe("win-desktop.example.ts.net");
  });

  test.each([
    ["見つからない", peers("nas.example.ts.net."), "win-desktop が tailnet に見つかりません"],
    ["tailnet の外の名前", peers("win-desktop.example.com."), "win-desktop が tailnet に見つかりません"],
    ["2 台に当たる", peers("win-desktop.a.ts.net.", "win-desktop.b.ts.net."), "win-desktop が 2 台以上あります"],
    ["Peer が無い", running, "win-desktop が tailnet に見つかりません"],
    ["形が違う", { Peer: [null, 3, { DNSName: 1 }] }, "win-desktop が tailnet に見つかりません"],
    ["オブジェクトでない", null, "win-desktop が tailnet に見つかりません"],
  ])("選ばずに、長い名前を入れるよう促す: %s", async (_name, status, message) => {
    const e = await thrown(find(status));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toContain(message);
    expect(e.message).toContain("win-desktop.xxxx.ts.net");
  });
});

describe("unexpose", () => {
  test("自分の分だけを消す", async () => {
    const f = fake(ours);
    expect(await f.tailscale.unexpose(8443, 47821)).toBe(true);
    expect(f.changes).toEqual(["serve --https=8443 off"]);
  });

  test.each([
    ["もう無い", {}, true],
    ["ほかの設定に変わった", served(8443, "http://127.0.0.1:3000"), true],
    ["ほかの道が足された", withPath, false],
    ["tailnet の外にも公開された", { ...ours, AllowFunnel: { "my-pc.example.ts.net:8443": true } }, false],
    ["TCP の中継に変わった", { TCP: { 8443: { TCPForward: "127.0.0.1:47821" } } }, false],
  ])("触らず、こちらへの公開が残っているかを返す: %s", async (_name, serve, gone) => {
    const f = fake(serve);
    expect(await f.tailscale.unexpose(8443, 47821)).toBe(gone);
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
