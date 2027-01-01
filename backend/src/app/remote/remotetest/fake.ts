// メモリの中の Transport、保存、錠と、進められる時計。app/remote のテストで使う。
// テストを持たない補助。テストのファイルからだけ import する。どれもマイクロタスクだけで届く。
import * as agent from "../../../domain/agent/agent";
import * as branch from "../../../domain/branch/branch";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import { type Address, type Fingerprint, type KnownPeer, newFingerprint } from "../../../domain/remote/remote";
import * as repo from "../../../domain/repo/repo";
import * as task from "../../../domain/task/task";
import type * as timeline from "../../../domain/timeline/timeline";
import * as workspace from "../../../domain/workspace/workspace";
import { settle } from "../../apptest/settle";
import type { Incoming, Received } from "../../session/session";
import type { Catalog } from "../catalog";
import type { Lock, Repository, Saved } from "../repository";
import type { Conn, Identity, Transport } from "../transport";

export class FakeClock {
  private time = Date.UTC(2026, 0, 1);
  private readonly timers = new Set<{ readonly at: number; readonly fn: () => void }>();

  readonly now = (): Date => new Date(this.time);

  readonly after = (ms: number, fn: () => void): (() => void) => {
    const timer = { at: this.time + ms, fn };
    this.timers.add(timer);
    return () => {
      this.timers.delete(timer);
    };
  };

  // 取り消されていないタイマーの数。
  get pending(): number {
    return this.timers.size;
  }

  // タイマーを動かさずに時刻だけを進める(スリープのあとのように)。
  jump(ms: number): void {
    this.time += ms;
  }

  // 期限の来るタイマーを早い順に動かしながら進める。1 つ動かすたびに、届くものを流し切る。
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    await settle();
    for (;;) {
      const next = [...this.timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.timers.delete(next);
      this.time = next.at;
      next.fn();
      await settle();
    }
    this.time = end;
  }
}

export class FakeConn implements Conn {
  readonly peer: Fingerprint | undefined;
  // この端から送った行
  readonly sent: string[] = [];
  // 閉じたあとに送ろうとした行
  readonly late: string[] = [];
  trusted = false;
  // 1 通の上限を広げた回数。偽の通信は上限を持たない
  widened = 0;
  isClosed = false;
  // 送ったものを流してから切った
  finished = false;
  readonly closed: Promise<void>;
  other: FakeConn | undefined;
  private onLine: ((line: string) => void) | undefined;
  private readonly inbox: string[] = [];
  // hold している間に届いた行
  private held: string[] | undefined;
  private resolveClosed: () => void = () => {};

  constructor(peer: Fingerprint | undefined) {
    this.peer = peer;
    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  start(onLine: (line: string) => void): void {
    this.onLine = onLine;
    for (const line of this.inbox.splice(0)) onLine(line);
  }

  trust(): void {
    this.trusted = true;
  }

  widen(): void {
    this.widened++;
  }

  send(line: string): void {
    if (this.isClosed) {
      this.late.push(line);
      return;
    }
    this.sent.push(line);
    const other = this.other;
    queueMicrotask(() => other?.deliver(line));
  }

  // 先に送った行は、切れる知らせより前に届く
  finish(): void {
    this.finished = true;
    this.close();
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.resolveClosed();
    const other = this.other;
    queueMicrotask(() => other?.close());
  }

  // この端に届く行を release まで止める。切れる知らせは止めないので、ほかの接続の出来事を先に届かせられる
  hold(): void {
    this.held = [];
  }

  release(): void {
    const lines = this.held ?? [];
    this.held = undefined;
    for (const line of lines) this.deliver(line);
  }

  // 相手の端が呼ぶ
  deliver(line: string): void {
    if (this.isClosed) return;
    if (this.held !== undefined) {
      this.held.push(line);
      return;
    }
    if (this.onLine === undefined) this.inbox.push(line);
    else this.onLine(line);
  }
}

// 待たせて、あとで進める門。
export class Gate {
  readonly opened: Promise<void>;
  open: () => void = () => {};

  constructor() {
    this.opened = new Promise((resolve) => {
      this.open = resolve;
    });
  }
}

// 鍵の置き場所の中身。サービスを作り直しても残るので、同じ実体を渡せば開き直しになる。
export class MemoryRepository implements Repository {
  identity: Identity | undefined;
  readonly peers = new Map<Fingerprint, KnownPeer>();
  loads = 0;
  // 鍵と相手を書いた回数
  identitySaves = 0;
  peerSaves = 0;
  // 開くまで、load と書き込みを返さない
  loadGate: Gate | undefined;
  saveGate: Gate | undefined;
  failLoad = false;
  failIdentity = false;
  failPeer = false;
  failRemove = false;
  failClear = false;
  clears = 0;
  // 開くまで clear を返さない
  clearGate: Gate | undefined;

  async load(): Promise<Saved> {
    this.loads++;
    await this.loadGate?.opened;
    if (this.failLoad) throw new Error("peers.json が壊れています: JSON ではありません");
    return { identity: this.identity, peers: [...this.peers.values()] };
  }

  async saveIdentity(i: Identity): Promise<void> {
    await this.saveGate?.opened;
    if (this.failIdentity) throw new Error("identity.json を書けません: ENOSPC");
    if (this.identity !== undefined) throw new ConflictError("identity.json は既にあります");
    this.identitySaves++;
    this.identity = i;
  }

  async savePeer(p: KnownPeer): Promise<void> {
    await this.saveGate?.opened;
    if (this.failPeer) throw new Error("peers.json を書けません: ENOSPC");
    if (this.identity === undefined) throw new ConflictError("identity.json がありません");
    this.peerSaves++;
    this.peers.set(p.fingerprint, p);
  }

  async removePeer(f: Fingerprint): Promise<void> {
    await this.saveGate?.opened;
    if (this.failRemove) throw new Error("peers.json を書けません: ENOSPC");
    this.peers.delete(f);
  }

  // saveGate では待たない。先に呼んだ保存より前に消すと、テストで分かる
  async clear(): Promise<void> {
    this.clears++;
    await this.clearGate?.opened;
    if (this.failClear) throw new Error("peers.json を消せません: EACCES");
    this.peers.clear();
    this.identity = undefined;
  }
}

export class MemoryLock implements Lock {
  held = false;
  attempts = 0;
  releases = 0;
  // 別の tsumugi が持っている
  busy = false;
  fail = false;
  gate: Gate | undefined;

  async acquire(): Promise<boolean> {
    this.attempts++;
    await this.gate?.opened;
    if (this.fail) throw new Error("lock.db を使えません: 14");
    if (this.busy) return false;
    this.held = true;
    return true;
  }

  async release(): Promise<void> {
    this.releases++;
    this.held = false;
  }
}

export class FakeCatalog implements Catalog {
  // app からは fspathtest を読めないので、どちらの OS でも絶対パスになる書き方にする
  private readonly ws = workspace.open(workspace.newName("work"), fspath.newAbs("//w/work"), []);
  readonly items: task.Task[] = [];
  // 開くまで tasks を返さない
  gate: Gate | undefined;
  error: Error | undefined;
  // エージェントの ID ごとの会話
  readonly timelines = new Map<string, timeline.Item[]>();
  timelineReads = 0;
  // 開くまで timeline を返さない
  timelineGate: Gate | undefined;
  timelineError: Error | undefined;

  // 表示名が title の、リードとエージェント members 体のタスクを足す。
  add(title: string, members = 0): task.Task {
    const name = task.newName(`t${this.items.length}`);
    const lead = agent.newLead(agent.newID(), task.dirFor(this.ws, name));
    const agents = Array.from({ length: members }, (_, i) =>
      agent.newAgent(
        agent.newID(),
        agent.newName(`a${i}`),
        // 2 つ目までが Windows の共有の名前になるので、フォルダは 3 つ目に置く
        repo.newPath("//w/repos/repo"),
        fspath.newAbs("//w/repos/repo"),
        lead.worktree,
        branch.newName("work"),
        branch.newName("main"),
        "approved",
      ),
    );
    const t = task
      .createWithLead(task.newID(), this.ws, name, lead, [])
      .with({ agents })
      .rename(task.parseTitle(title));
    this.items.push(t);
    return t;
  }

  async workspaces(): Promise<workspace.Workspace[]> {
    return [this.ws];
  }

  async tasks(): Promise<task.Task[]> {
    await this.gate?.opened;
    if (this.error !== undefined) throw this.error;
    return [...this.items];
  }

  // id の会話に 1 件の発言を足す。
  say(id: agent.ID | string, text: string): void {
    const key = id.toString();
    const message: timeline.Item = { kind: "message", at: new Date(0), role: "assistant", text, rewritable: false };
    this.timelines.set(key, [...(this.timelines.get(key) ?? []), message]);
  }

  async timeline(id: agent.ID): Promise<timeline.Item[]> {
    this.timelineReads++;
    await this.timelineGate?.opened;
    if (this.timelineError !== undefined) throw this.timelineError;
    return [...(this.timelines.get(id.toString()) ?? [])];
  }

  status(): agent.Status {
    return "idle";
  }

  async send(_: agent.ID, m: Incoming): Promise<Received> {
    m.admit("record");
    return { kind: "accepted" };
  }

  async hasMessage(): Promise<boolean> {
    return false;
  }
}

type Listener = { readonly i: Identity; readonly onConn: (c: Conn) => void; readonly accepted: FakeConn[] };

export class FakeNetwork {
  readonly listeners = new Map<string, Listener>();
  // つないだ順。dialed はつなぎに行った端、accepted は受けた端
  readonly links: { readonly dialed: FakeConn; readonly accepted: FakeConn }[] = [];
  readonly identities: Identity[] = [];
  // 立てている間につないだ接続は、両端とも届く行を release まで止める
  holdNew = false;

  // まだ閉じていない端の数。
  get open(): number {
    return this.links.flatMap((l) => [l.dialed, l.accepted]).filter((c) => !c.isClosed).length;
  }
}

export class FakeTransport implements Transport {
  private readonly net: FakeNetwork;
  private readonly host: string;
  dials = 0;
  // 開くまで listen と dial を返さない
  listenGate: Gate | undefined;
  dialGate: Gate | undefined;
  // 取り消されても dial を投げない
  ignoreAbort = false;
  // 相手に指紋を見せない
  anonymous = false;
  // ほかのアプリがポートを使っている
  busy = false;

  constructor(net: FakeNetwork, host: string) {
    this.net = net;
    this.host = host;
  }

  createIdentity(): Identity {
    const n = this.net.identities.length + 1;
    const i = { key: `private-key-${n}`, cert: `certificate-${n}` };
    this.net.identities.push(i);
    return i;
  }

  fingerprint(i: Identity): Fingerprint {
    return newFingerprint(i.cert.replace("certificate-", "").padStart(64, "0"));
  }

  async listen(i: Identity, onConn: (c: Conn) => void): Promise<{ close(): void }> {
    await this.listenGate?.opened;
    if (this.busy || this.net.listeners.has(this.host)) {
      throw new ConflictError("ポート 28460 で待ち受けられません");
    }
    const listener: Listener = { i, onConn, accepted: [] };
    this.net.listeners.set(this.host, listener);
    return {
      close: () => {
        if (this.net.listeners.get(this.host) === listener) this.net.listeners.delete(this.host);
        for (const c of listener.accepted) if (!c.trusted) c.close();
      },
    };
  }

  async dial(i: Identity, to: Address, signal: AbortSignal): Promise<FakeConn> {
    this.dials++;
    const gate = this.dialGate;
    if (gate !== undefined) {
      const aborted = new Promise<void>((resolve) => {
        if (!this.ignoreAbort) signal.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([gate.opened, aborted]);
    }
    if (!this.ignoreAbort) signal.throwIfAborted();
    const listener = this.net.listeners.get(to);
    if (listener === undefined) throw new ConflictError("相手の PC に届きません");
    const dialed = new FakeConn(this.fingerprint(listener.i));
    const accepted = new FakeConn(this.anonymous ? undefined : this.fingerprint(i));
    dialed.other = accepted;
    accepted.other = dialed;
    if (this.net.holdNew) {
      dialed.hold();
      accepted.hold();
    }
    listener.accepted.push(accepted);
    this.net.links.push({ dialed, accepted });
    listener.onConn(accepted);
    return dialed;
  }

  addresses(): { name: string; address: string }[] {
    return [{ name: "en0", address: this.host }];
  }
}
