// compose で組み立てた 2 台をつなぐ、main のテストの補助。テストは置かない。
import { expect } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import * as remotetest from "../app/remote/remotetest/fake";
import type { Identity, Transport } from "../app/remote/transport";
import * as sessiontest from "../app/session/sessiontest/fake";
import * as fspath from "../domain/fspath/fspath";
import { createIdentity, fingerprint } from "../infra/remotelink/certificate";
import { Tls } from "../infra/remotelink/link";
import type { RemoteView } from "../rpc/views";
import { type Composed, compose, type Host, type System } from "./compose";
import type { NotificationClick, NotificationOptions } from "./notifier";
import type { Messages } from "./publisher";

export const dirs: string[] = [];
export const pcs: PC[] = [];
// 置き場所。enabled があれば、前に保存した remote.json を置く。
export function supportDir(enabled?: boolean): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-remotelink-"));
  dirs.push(dir);
  if (enabled !== undefined) writeFileSync(path.join(dir, "remote.json"), JSON.stringify({ enabled }));
  return dir;
}

// dir の下の全部のファイル(相対パス → 中身)と、ディレクトリ。
export function snapshot(dir: string): { files: Map<string, string>; directories: string[] } {
  const files = new Map<string, string>();
  const directories: string[] = [];
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) directories.push(name);
    else files.set(name, readFileSync(file, "utf8"));
  }
  return { files, directories };
}

// 画面の側から見た 1 台。
export type PC = {
  readonly dir: string;
  // System.remoteDir に渡した鍵の置き場所
  readonly keyDir: string;
  readonly c: Composed;
  readonly transport: Transport;
  // 出した OS の通知と、それを押す口、窓を前に出した回数、画面に送ったものの名前
  readonly shown: NotificationOptions[];
  readonly click: (o: NotificationOptions) => void;
  readonly fronted: () => number;
  readonly sent: string[];
  // 画面に送った remoteChanged の数
  readonly changes: () => number;
  // 画面に送った remoteTasksChanged の相手の id と、何かを画面に送るたびの知らせ
  readonly tasksChanged: string[];
  readonly messages: sessiontest.Watch;
  readonly status: () => Promise<RemoteView>;
  // 状態が ok になるまで、remoteChanged が来るたびに取り直す
  readonly until: (ok: (v: RemoteView) => boolean) => Promise<RemoteView>;
};

// keyDir を渡すと、前と同じ鍵の置き場所で組み立てる(開き直し)。
export async function boot(
  dir: string,
  transport: Transport,
  focused = false,
  keyDir = path.join(supportDir(), "keys"),
): Promise<PC> {
  const shown: NotificationOptions[] = [];
  const clicks: ((c: NotificationClick) => void)[] = [];
  const sent: string[] = [];
  const tasksChanged: string[] = [];
  const messages = new sessiontest.Watch();
  let fronted = 0;
  let changes = 0;
  const waiting: (() => void)[] = [];
  const host: Host = {
    notifications: {
      showNotification: (o) => {
        shown.push(o);
        return o.id;
      },
      onNotificationClick: (cb) => {
        clicks.push(cb);
        return () => {};
      },
    },
    dock: { setBadge: () => true },
    focused: () => focused,
    bringToFront: () => {
      fronted++;
    },
    send: (name, payload) => {
      sent.push(name);
      if (name === "remoteTasksChanged") tasksChanged.push((payload as Messages["remoteTasksChanged"]).peerId);
      messages.notify();
      if (name !== "remoteChanged") return;
      changes++;
      for (const f of waiting.splice(0)) f();
    },
    pickFolder: async () => [],
    openExternal: () => true,
    openPath: () => true,
    writeClipboard: () => {},
    pickSaveFolder: async () => [],
  };
  const sys: System = {
    startLog: () => {},
    importEnv: async () => {},
    appSupportDir: () => fspath.newAbs(dir),
    remoteDir: () => ({ dir: fspath.newAbs(keyDir), others: [], unavailable: undefined }),
    ghqRoot: async () => {
      throw new Error("ghq: not found");
    },
    cli: new sessiontest.Adapter(new sessiontest.Watch()),
    transport,
    checkVersion: async () => ({ warning: "" }),
  };
  const c = await compose(host, sys);
  c.start();
  await c.refreshed;
  const status = async () => {
    const got = await c.handlers.remoteStatus(undefined);
    if (!got.ok) throw new Error(got.error.message);
    return got.value;
  };
  const pc: PC = {
    dir,
    keyDir,
    c,
    transport,
    shown,
    click: (o) => {
      for (const cb of clicks) cb({ id: o.id, data: o.data, actionIdentifier: "default" });
    },
    fronted: () => fronted,
    sent,
    changes: () => changes,
    tasksChanged,
    messages,
    status,
    until: async (ok) => {
      for (;;) {
        const next = new Promise<void>((resolve) => waiting.push(resolve));
        const v = await status();
        if (ok(v)) return v;
        await next;
      }
    },
  };
  pcs.push(pc);
  return pc;
}

// 鍵の部品は、保存する前に鍵と証明書の組を確かめるので、偽の通信でも本物の鍵を使う。
class KeyedTransport extends remotetest.FakeTransport {
  override createIdentity() {
    return createIdentity();
  }

  override fingerprint(i: Identity) {
    return fingerprint(i);
  }
}

// 2 台が使うつなぎ。address は、a を指すアドレス。
export type Net = { a: Transport; b: Transport; address: string };

export async function memory(): Promise<Net> {
  const network = new remotetest.FakeNetwork();
  return {
    a: new KeyedTransport(network, "192.0.2.1"),
    b: new KeyedTransport(network, "192.0.2.2"),
    address: "192.0.2.1",
  };
}

// 127.0.0.1 の空きポート。
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

// 待ち受けるのはコードを出した側だけなので、同じポートを 2 台に渡す。
export async function real(): Promise<Net> {
  const o = { port: await freePort(), host: "127.0.0.1" };
  return { a: new Tls(o), b: new Tls(o), address: "127.0.0.1" };
}

export const cannotListen =
  !process.env["CI"] &&
  !(await freePort().then(
    () => true,
    () => false,
  ));

export async function issue(pc: PC): Promise<RemoteView> {
  expect(await pc.c.handlers.issueRemoteCode(undefined)).toEqual({ ok: true, value: undefined });
  return pc.status();
}

// b が a のコードでつなぎ、a が許可するところまで通す。
export async function join(a: PC, b: PC, address: string, code: string): Promise<void> {
  const connecting = b.c.handlers.connectRemote({ address, code });
  const { request } = await a.until((v) => v.request !== null);
  expect(await a.c.handlers.approveRemote({ id: request?.id ?? "" })).toEqual({ ok: true, value: undefined });
  expect(await connecting).toEqual({ ok: true, value: undefined });
}
