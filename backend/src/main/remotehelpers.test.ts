// compose で組み立てた 2 台をつなぐ、main のテストの補助。テストは置かない。
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import * as remotetest from "../app/remote/remotetest/fake";
import type { Conn, Identity, Transport } from "../app/remote/transport";
import * as sessiontest from "../app/session/sessiontest/fake";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import * as fspath from "../domain/fspath/fspath";
import type * as remote from "../domain/remote/remote";
import * as repo from "../domain/repo/repo";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as filestore from "../infra/filestore/filestore";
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

// 相手に渡さないパスに入れる目印
export const wsMarker = "wsdir-marker";
export const repoMarker = "repodir-marker";

export const title = (label: string) => `秘密の表示名-${label}`;
export const wsTitle = (label: string) => `秘密の作業場-${label}`;

// エージェントの名前と表示名
export const agentName = (label: string) => `agentname-marker-${label}`;
export const agentTitle = (label: string) => `秘密のエージェント表示名-${label}`;

// 保存済みのタスクを持つ置き場所。表示名のあるタスク(リードとエージェント)と、アーカイブしたタスクがある。
export async function seeded(label: string) {
  const dir = supportDir(true);
  const wsDir = path.join(dir, wsMarker);
  mkdirSync(wsDir);
  const ws = workspace.open(
    workspace.newName(`ws-${label}`),
    fspath.newAbs(wsDir),
    [],
    false,
    false,
    workspace.newTitle(wsTitle(label)),
  );
  const make = (name: string) => {
    const taskName = task.newName(name);
    const taskDir = task.dirFor(ws, taskName);
    const repoDir = fspath.newAbs(path.join(dir, repoMarker, "aurora"));
    const checkout: task.Checkout = {
      name: agent.newName(agentName(label)),
      repo: repo.newPath(repoDir.toString()),
      repoDir,
      worktree: taskDir.join("aurora"),
      base: branch.newName("main"),
      branch: undefined,
    };
    const lead = agent.newLead(agent.newID(), taskDir);
    const created = task.createWithLead(task.newID(), ws, taskName, lead, [checkout]);
    const member = agent
      .newAgent(
        agent.newID(),
        checkout.name,
        checkout.repo,
        checkout.repoDir,
        checkout.worktree,
        branch.newName("feature/sso"),
        checkout.base,
        "approved",
      )
      .with({ title: agent.newTitle(agentTitle(label)) });
    return created.with({ agents: [member] });
  };
  const shown = make("feature/sso").rename(task.parseTitle(title(label)));
  const archived = make(`archived-${label}`).archive();
  const { store } = filestore.open(fspath.newAbs(dir));
  await store.workspaces().save(ws);
  await store.tasks().save(shown);
  await store.tasks().save(archived);
  return { dir, ws, shown, archived };
}

export type Seeded = Awaited<ReturnType<typeof seeded>>;

// この PC から送った行を、接続と一緒に onSend に渡す。boot の前に呼ぶ。
export function recording(t: Transport, onSend: (line: string, conn: Conn) => void): Transport {
  const record = <C extends Conn>(c: C): C => {
    const send = c.send.bind(c);
    c.send = (line) => {
      onSend(line, c);
      send(line);
    };
    return c;
  };
  const dial = t.dial.bind(t);
  const listen = t.listen.bind(t);
  t.dial = async (...args) => record(await dial(...args));
  t.listen = (identity, onConn) => listen(identity, (c) => onConn(record(c)));
  return t;
}

// seeded の 2 台をつなぐ。aId は b から見た a の id、bId はその逆。
// operations は、渡した側だけが compose の既定の値の代わりに使う。
export async function connected(
  n: Net,
  operations: { a?: readonly remote.Operation[]; b?: readonly remote.Operation[] } = {},
  prepare: (sa: Seeded, sb: Seeded) => Promise<void> = async () => {},
) {
  const [sa, sb] = [await seeded("a"), await seeded("b")];
  await prepare(sa, sb);
  const lines: string[] = [];
  // 送るたびに知らせる
  const wire = new sessiontest.Watch();
  const side = () => {
    const sent: string[] = [];
    const conns: Conn[] = [];
    const onSend = (line: string, conn: Conn) => {
      lines.push(line);
      sent.push(line);
      conns.push(conn);
      wire.notify();
    };
    return { sent, conns, onSend };
  };
  const [fromA, fromB] = [side(), side()];
  const a = await boot(sa.dir, recording(n.a, fromA.onSend), false, undefined, operations.a);
  const b = await boot(sb.dir, recording(n.b, fromB.onSend), false, undefined, operations.b);
  await join(a, b, n.address, (await issue(a)).code);
  const aId = (await b.status()).peers[0]?.id ?? "";
  const bId = (await a.status()).peers[0]?.id ?? "";
  return { a, b, sa, sb, aId, bId, lines, fromA, fromB, wire };
}

// 画面の側から見た 1 台。
export type PC = {
  readonly dir: string;
  // System.remoteDir に渡した鍵の置き場所
  readonly keyDir: string;
  readonly c: Composed;
  readonly transport: Transport;
  // この PC のエージェントが使う偽の CLI(Claude と Codex で 1 つ)
  readonly cli: sessiontest.Adapter;
  // 出した OS の通知と、それを押す口、窓を前に出した回数、画面に送ったものの名前
  readonly shown: NotificationOptions[];
  readonly click: (o: NotificationOptions) => void;
  readonly fronted: () => number;
  readonly sent: string[];
  // 画面に送った remoteChanged の数
  readonly changes: () => number;
  // 画面に送った remoteTasksChanged の相手の id と、何かを画面に送るたびの知らせ
  readonly tasksChanged: string[];
  // 画面に送った remoteTimelineChanged と、画面に送った全部の中身
  readonly timelineChanged: Messages["remoteTimelineChanged"][];
  readonly payloads: string[];
  readonly messages: sessiontest.Watch;
  readonly status: () => Promise<RemoteView>;
  // 状態が ok になるまで、remoteChanged が来るたびに取り直す
  readonly until: (ok: (v: RemoteView) => boolean) => Promise<RemoteView>;
};

// keyDir を渡すと、前と同じ鍵の置き場所で組み立てる(開き直し)。operations を省くと、compose の既定の値。
export async function boot(
  dir: string,
  transport: Transport,
  focused = false,
  keyDir = path.join(supportDir(), "keys"),
  operations?: readonly remote.Operation[],
): Promise<PC> {
  const shown: NotificationOptions[] = [];
  const clicks: ((c: NotificationClick) => void)[] = [];
  const sent: string[] = [];
  const tasksChanged: string[] = [];
  const timelineChanged: Messages["remoteTimelineChanged"][] = [];
  const payloads: string[] = [];
  const messages = new sessiontest.Watch();
  let fronted = 0;
  let changes = 0;
  const waiting: (() => void)[] = [];
  const cli = new sessiontest.Adapter(new sessiontest.Watch());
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
      payloads.push(JSON.stringify(payload));
      if (name === "remoteTimelineChanged") timelineChanged.push(payload as Messages["remoteTimelineChanged"]);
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
    clis: () => ({ claude: cli, openai: cli }),
    codexUnavailable: undefined,
    transport,
    checkVersion: async () => ({ warning: "" }),
  };
  const c = await compose(host, sys, operations);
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
    cli,
    shown,
    click: (o) => {
      for (const cb of clicks) cb({ id: o.id, data: o.data, actionIdentifier: "default" });
    },
    fronted: () => fronted,
    sent,
    changes: () => changes,
    tasksChanged,
    timelineChanged,
    payloads,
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
