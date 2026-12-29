import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { captureLogs } from "../../app/remote/helpers.test";
import { ConflictError } from "../../domain/errors";
import { type Listener, listen, WebSocketDialer } from "../../infra/websocket/websocket";
import { compose } from "../compose";
import { fakeHost, fakeSystem } from "../helpers.test";
import { login, Net } from "./helpers.test";
import { deviceName, realRemote } from "./system";

// 手元のポートで待ち受けられない環境(縛りの中など)では飛ばす
const canListen = (() => {
  try {
    void Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
})();

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tsumugi-remote-system-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
captureLogs();

test("PC の名前は、ホスト名から作る", () => {
  expect(deviceName("my-mac.local")).toBe(deviceName("my-mac"));
  expect(String(deviceName("my-mac.local"))).toBe("my-mac");
  expect(String(deviceName(""))).toBe("PC");
});

test.skipIf(!canListen)("ポートが使われていれば、理由の分かる ConflictError にする", async () => {
  const first = await realRemote().listen(() => {});
  try {
    const e = await realRemote()
      .listen(() => {})
      .catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ConflictError);
  } finally {
    await first.close();
  }
});

test.skipIf(!canListen)("本物の WebSocket で、ペアリングから要求の往復まで通る", async () => {
  const net = new Net();
  let listener: Listener | undefined;
  const start = async (name: string) => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    const remote = net.system(name, dir, {
      // 利用者名は tailscale serve が付けるので、ここで足す
      listen: async (onChannel) => {
        listener = listen({ port: 0, onChannel: (channel) => onChannel(channel, login) });
        return listener;
      },
      dialer: () => new WebSocketDialer(`ws://127.0.0.1:${listener?.port}`),
    });
    const app = await compose(fakeHost().host, fakeSystem(dir).sys, remote);
    app.start();
    return app;
  };
  const [mac, win] = [await start("mac"), await start("win")];
  try {
    expect(await win.handlers.setRemoteAccess({ on: true })).toMatchObject({ ok: true });
    const code = await win.handlers.startPairing(undefined);
    if (!code.ok) throw new Error(code.error.message);
    expect(await mac.handlers.pairMachine({ host: "win", code: code.value.code })).toMatchObject({ ok: true });
    let machine = "";
    for (let i = 0; i < 400; i++) {
      const got = await mac.handlers.machines(undefined);
      const other = got.ok ? got.value[1] : undefined;
      machine = other?.id ?? "";
      if (other?.state === "online") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await mac.handlers.remoteCall({ machine, method: "tree", params: undefined })).toEqual({
      ok: true,
      value: [],
    });
  } finally {
    await Promise.all([mac.shutdown.run(), win.shutdown.run()]);
    await Promise.all([mac.refreshed, win.refreshed]);
  }
});
