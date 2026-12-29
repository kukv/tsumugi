// app/remote のテストで共有する補助。テストは置かない。
import { afterEach, beforeEach, spyOn } from "bun:test";
import * as remote from "../../domain/remote/remote";
import { newPrivateKey, nodeCrypto, openIdentity } from "../../infra/remotestore/crypto";
import { settle } from "../apptest/settle";
import type { Channel, Dialer, Endpoint } from "./channel";
import { Connector, type ConnectorDeps } from "./connector";
import type { Crypto } from "./crypto";
import type { Clock, Greeting, MachineRepository, PeerRepository } from "./deps";
import * as handshake from "./handshake";
import { Host } from "./host";

// 署名などは本物を使い、重い scrypt だけを軽いものに替える(本物は infra/remotestore のテストで確かめる)。
export const crypto: Crypto = {
  ...nodeCrypto,
  stretch: async (code, salt) => new TextEncoder().encode(nodeCrypto.hash(`${code}/${salt}`).slice(0, 32)),
};

export function newSelf(): handshake.Self {
  return { crypto, identity: openIdentity(newPrivateKey()) };
}

// captureLogs は、呼んだファイルのテストのあいだだけ console を差し替え、書かれたものを返す関数を返す。
// 差し替えはほかのファイルのテストにも効くので、テストごとに戻す。
export function captureLogs(): () => string {
  let logs = "";
  let restore: (() => void)[] = [];
  beforeEach(() => {
    logs = "";
    restore = (["info", "warn", "error"] as const).map((m) => {
      const spy = spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logs += `${JSON.stringify(args)}\n`;
      });
      return () => spy.mockRestore();
    });
  });
  afterEach(() => {
    for (const r of restore) r();
  });
  return () => logs;
}

// FakeClock は advance で進める時計。
export class FakeClock implements Clock {
  private ms = Date.UTC(2026, 0, 1);
  private timers: { at: number; fn: () => void }[] = [];

  now(): Date {
    return new Date(this.ms);
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { at: this.ms + ms, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((t) => t !== timer);
    };
  }

  // 期限の来たタイマーを早い順に動かしながら進める。
  async advance(ms: number): Promise<void> {
    const end = this.ms + ms;
    for (;;) {
      await settle();
      const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.ms = Math.max(this.ms, next.at);
      next.fn();
    }
    this.ms = end;
    await settle();
  }

  // タイマーを動かさずに時刻だけを進める(PC のスリープ)。
  sleep(ms: number): void {
    this.ms += ms;
  }
}

class FakeChannel implements Channel {
  peer: FakeChannel | undefined;
  private message: ((text: string) => void) | undefined;
  private closer: (() => void) | undefined;
  private unread: string[] = [];
  private closed = false;
  private told = false;

  constructor(private readonly filter: (text: string) => string[]) {}

  send(text: string): void {
    if (this.closed) return;
    for (const t of this.filter(text)) queueMicrotask(() => this.peer?.receive(t));
  }
  onMessage(cb: (text: string) => void): void {
    this.message = cb;
    for (const t of this.unread.splice(0)) cb(t);
  }
  onClose(cb: () => void): void {
    this.closer = cb;
    this.tell();
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.tell());
    // 送り残しが届いてから、相手も閉じる
    queueMicrotask(() => this.peer?.close());
  }

  receive(text: string): void {
    if (this.closed) return;
    if (this.message === undefined) this.unread.push(text);
    else this.message(text);
  }
  private tell(): void {
    if (!this.closed || this.told || this.closer === undefined) return;
    this.told = true;
    this.closer();
  }
}

// Tap は通信路に割り込む者。返したものが相手に届く。
export type Tap = { up?: (text: string) => string[]; down?: (text: string) => string[] };

// つなぐ側と受ける側の組。
export function channels(tap: Tap = {}): { client: Channel; server: Channel } {
  const client = new FakeChannel((t) => tap.up?.(t) ?? [t]);
  const server = new FakeChannel((t) => tap.down?.(t) ?? [t]);
  client.peer = server;
  server.peer = client;
  return { client, server };
}

export class MemoryPeers implements PeerRepository {
  items: remote.Peer[] = [];
  list(): Promise<readonly remote.Peer[]> {
    return Promise.resolve(this.items);
  }
  save(peer: remote.Peer): Promise<void> {
    this.items = [...this.items.filter((p) => p.id !== peer.id), peer];
    return Promise.resolve();
  }
  delete(id: remote.PeerID): Promise<void> {
    this.items = this.items.filter((p) => p.id !== id);
    return Promise.resolve();
  }
}

export class MemoryMachines implements MachineRepository {
  items: remote.Machine[] = [];
  list(): Promise<readonly remote.Machine[]> {
    return Promise.resolve(this.items);
  }
  save(machine: remote.Machine): Promise<void> {
    this.items = [...this.items.filter((m) => m.id !== machine.id), machine];
    return Promise.resolve();
  }
  delete(id: remote.PeerID): Promise<void> {
    this.items = this.items.filter((m) => m.id !== id);
    return Promise.resolve();
  }
}

// FakeEndpoint は受けた要求を記録し、answer の返すものを Result として返す。
export class FakeEndpoint implements Endpoint {
  readonly calls: { method: string; params: unknown }[] = [];
  answer: (method: string, params: unknown) => Promise<unknown> = (method) =>
    Promise.resolve({ ok: true, value: method });
  opened = 0;
  closed = 0;
  push: (name: string, payload: unknown) => void = () => {};

  open(push: (name: string, payload: unknown) => void) {
    this.opened++;
    this.push = push;
    return {
      call: (method: string, params: unknown) => {
        this.calls.push({ method, params });
        return this.answer(method, params);
      },
      close: () => {
        this.closed++;
        return Promise.resolve();
      },
    };
  }
}

export const login = "taro@example.com";

// World は、受ける PC(server)とつなぐ PC(client)の組。
export class World {
  readonly clock = new FakeClock();
  readonly server = newSelf();
  readonly client = newSelf();
  readonly peers = new MemoryPeers();
  readonly machines = new MemoryMachines();
  readonly endpoint = new FakeEndpoint();
  readonly states: string[] = [];
  readonly pushes: { name: string; payload: unknown }[] = [];
  login: string | undefined = login;
  tap: Tap = {};
  // false なら、つなごうとしても失敗する
  reachable = true;
  dials = 0;
  host = this.newHost({ version: "1", boot: "boot-1" });
  private current: Channel | undefined;
  private ids = 0;

  newHost(greeting: Greeting): Host {
    const host = new Host({
      self: this.server,
      name: remote.newDeviceName("server-pc"),
      greeting,
      peers: this.peers,
      endpoint: this.endpoint,
      clock: this.clock,
    });
    host.setAccepting(true);
    return host;
  }

  readonly dialer: Dialer = {
    dial: () => {
      this.dials++;
      if (!this.reachable) return Promise.reject(new Error("届かない"));
      const { client, server } = channels(this.tap);
      this.current = client;
      this.host.accept(server, this.login);
      return Promise.resolve(client);
    },
  };

  // 通信路を切る。
  cut(): void {
    this.current?.close();
  }

  // ペアリングを済ませたことにする。
  allow(): void {
    this.peers.items = [
      remote.newPeer({
        id: crypto.peerID(this.client.identity.publicKey),
        name: "client-pc",
        key: this.client.identity.publicKey,
        login,
      }),
    ];
  }

  connector(over: Partial<ConnectorDeps> = {}): Connector {
    return new Connector({
      dialer: this.dialer,
      authenticate: (box) => handshake.connect(box, this.client, this.server.identity.publicKey),
      clock: this.clock,
      greeting: { version: "1", boot: "client-boot" },
      newID: () => `req-${++this.ids}`,
      restricted: true,
      label: "server-id",
      onState: (state, version) => this.states.push(version === "" ? state : `${state} ${version}`),
      onPush: (name, payload) => this.pushes.push({ name, payload }),
      ...over,
    });
  }

  // つながった Connector を返す。
  async online(over: Partial<ConnectorDeps> = {}): Promise<Connector> {
    this.allow();
    const c = this.connector(over);
    c.start();
    await settle();
    return c;
  }
}

// 投げたものを返す。まだ決まっていなければ "pending"、投げなければ "resolved"。
export async function outcome(p: Promise<unknown>): Promise<unknown> {
  let got: unknown = "pending";
  void p.then(
    () => (got = "resolved"),
    (e: unknown) => (got = e),
  );
  await settle();
  return got;
}
