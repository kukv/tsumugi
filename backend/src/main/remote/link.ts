// ほかの PC とのつながりを、手元のコアと画面に結ぶ。
// つなぐ側(保存した相手につなぎ、要求と届いたメッセージを運ぶ)と、受ける側(手元のコアをほかの PC に見せる)の両方を持つ。
import type { Notice, Request } from "../../app/attention/watcher";
import { Access } from "../../app/remote/access";
import * as handshake from "../../app/remote/handshake";
import { Host } from "../../app/remote/host";
import { pairMachine } from "../../app/remote/pair";
import { ConflictError, errorText, NotFoundError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { RemoteStore } from "../../infra/remotestore/remotestore";
import {
  type DistroView,
  localMachine,
  type MachineView,
  type RemoteRequests,
  type RemoteSettingsView,
} from "../../rpc/remote";
import type { ApiErrorBody, Result } from "../../rpc/schema";
import type { Core, Link } from "../core";
import { requestData } from "../notifier";
import type { LocalSend } from "../publisher";
import { wrapper } from "../rpc";
import type { Badges } from "./badges";
import { coreEndpoint } from "./endpoint";
import { MachineList } from "./list";
import type { Distros } from "./ports";
import { routePush } from "./pushes";
import type { RemoteSystem } from "./system";

// RemoteHandlers は、手元の画面からの、ほかの PC に関わる要求の受け手。
export type RemoteHandlers = {
  [K in keyof RemoteRequests]: (params: RemoteRequests[K]["params"]) => Promise<RemoteRequests[K]["response"]>;
};

export type RemoteLinkDeps = {
  readonly sys: RemoteSystem;
  readonly send: LocalSend;
  readonly badges: Badges;
  // ほかの PC の返事待ちの通知を出す
  readonly notify: (from: { readonly id: string; readonly name: string }, n: Notice) => void;
};

// Parts は保存したものを読んでから作るもの。
type Parts = { readonly store: RemoteStore; readonly access: Access };

// RemoteLink はリモート接続の全体。使わない人の PC では、保存を読むだけで、何も書かず、待ち受けず、外のコマンドも流さない。
export class RemoteLink implements Link {
  readonly machines: MachineList;
  private core: Core | undefined;
  private host: Host | undefined;
  // どちらも、失敗したら次に使うときに作り直す
  private readonly parts = lazy(() => this.open());
  private readonly newHost = lazy(() => this.openHost());
  private stopping: Promise<void> | undefined;
  private closed: Promise<void> | undefined;

  constructor(private readonly d: RemoteLinkDeps) {
    const { sys, send, badges, notify } = d;
    this.machines = new MachineList({
      clock: sys.clock,
      greeting: sys.greeting,
      newID: sys.newID,
      onChange: (id, online) => {
        // つながると、相手が今の件数を送ってくる
        if (!online) badges.report(id, 0);
        this.tell(() => send("machineChanged", { id }));
      },
      onPush: (from, name, payload) =>
        routePush(
          {
            send: (n, p) => this.tell(() => send(n, p)),
            notify,
            count: (machine, count) => badges.report(machine, count),
          },
          from,
          name,
          payload,
        ),
    });
  }

  // 保存した相手につなぎ、受け付けを保存した設定のとおりにする。
  start(core: Core): void {
    this.core = core;
    void this.resume().catch((e: unknown) => console.error("リモート接続を始められません", { err: errorText(e) }));
  }

  // ほかの PC からの接続を切り、公開を消し、待ち受けを閉じる。
  stopAccepting(): Promise<void> {
    this.stopping ??= this.parts().then(
      ({ access }) => access.close(),
      // 保存したものを読めなければ、受け付けてもいない
      () => undefined,
    );
    return this.stopping;
  }

  // つないだ相手とのつながりも切る。
  close(): Promise<void> {
    this.closed ??= this.shut();
    return this.closed;
  }

  // 窓が前に来た。窓のイベントから呼ばれるので投げない。
  focused(): void {
    try {
      this.machines.retryNow();
    } catch (e) {
      console.error("ほかの PC につなぎ直せません", { err: errorText(e) });
    }
  }

  // ほかの PC の通知が押された。もう外した PC なら何もしない。
  openAttention(machine: string, r: Request): void {
    if (this.machines.has(machine)) this.d.send("remoteAttentionOpen", { machine, ...requestData(r) });
  }

  // handlers は要求の受け手を返す。marshal と closing は wrapper と同じ。distros は WSL を扱う部品で、無ければ undefined。
  handlers(
    marshal: (e: unknown) => Promise<ApiErrorBody>,
    closing: () => boolean,
    distros: Distros | undefined,
  ): RemoteHandlers {
    const wrap = wrapper(marshal, closing);
    const call = wrap((p: RemoteRequests["remoteCall"]["params"]) => this.call(p.machine, p.method, p.params));
    return {
      machines: wrap(() => this.views()),
      // 相手の返した Result を包み直さない
      remoteCall: async (p) => {
        const r = await call(p);
        return r.ok ? r.value : r;
      },
      remoteSettings: wrap(() => this.settings(distros)),
      setRemoteAccess: wrap(async (p) => this.setAccess(p.on)),
      startPairing: wrap(() => this.startPairing()),
      pairMachine: wrap((p) => this.pair(p.host, p.code)),
      removeMachine: wrap((p) => this.removeMachine(p.id)),
      revokePeer: wrap((p) => this.revokePeer(p.id)),
      setDistro: wrap(async (p) => {
        if (distros === undefined) throw new NotFoundError("WSL");
        await distros.set(p.name, p.on);
      }),
    };
  }

  private views(): MachineView[] {
    const { name, greeting } = this.d.sys;
    const local = {
      id: localMachine,
      kind: "local",
      name,
      via: "",
      state: "online",
      version: greeting.version,
    } as const;
    return [local, ...this.machines.views()];
  }

  private async call(machine: string, method: string, params: unknown): Promise<Result<unknown>> {
    const got = await this.machines.call(machine, method, params);
    if (!isResult(got)) throw new ConflictError("相手の PC の返事を読めません");
    return got;
  }

  // Tailscale が無くても、保存データが壊れていても、投げずに返す。
  private async settings(distros: Distros | undefined): Promise<RemoteSettingsView> {
    const ready = this.d.sys.accessReleased;
    const list = await listDistros(distros);
    try {
      const { store, access } = await this.parts();
      const peers = (await store.peers.list()).map((p) => ({ id: p.id, name: p.name }));
      return { ready, ...access.status(), peers, distros: list };
    } catch (e) {
      return { ready, on: false, problem: errorText(e), peers: [], distros: list };
    }
  }

  private async setAccess(on: boolean): Promise<void> {
    const { access } = await this.parts();
    await access.setOn(on);
  }

  private async startPairing(): Promise<{ code: string; expiresAt: string }> {
    const { access } = await this.parts();
    const { problem } = access.status();
    if (problem !== "") throw new ConflictError("いまは、ほかの PC からの接続を受けられていません");
    if (this.host === undefined) throw new ConflictError("リモート接続がオフです");
    const { code, expiresAt } = this.host.startPairing();
    return { code: code.toString(), expiresAt: expiresAt.toISOString() };
  }

  private async pair(rawHost: string, code: string): Promise<void> {
    const { sys } = this.d;
    const input = remote.parseHostName(rawHost);
    const host = input.kind === "full" ? input.name : await sys.fullName(input.name);
    const { store } = await this.parts();
    const self = { crypto: sys.crypto, identity: await store.identity() };
    const deps = { self, name: sys.name, machines: store.machines, clock: sys.clock };
    this.connect(self, await pairMachine(deps, sys.dialer(host), host, code));
  }

  private connect(self: handshake.Self, m: remote.Machine): void {
    this.machines.add({
      id: m.id,
      kind: "remote",
      name: m.name,
      dialer: this.d.sys.dialer(m.host),
      authenticate: (box) => handshake.connect(box, self, m.key),
      restricted: true,
    });
  }

  private async removeMachine(id: string): Promise<void> {
    const { store } = await this.parts();
    await store.machines.delete(remote.parsePeerID(id));
    this.machines.remove(id);
  }

  private async revokePeer(raw: string): Promise<void> {
    const id = remote.parsePeerID(raw);
    const { store } = await this.parts();
    // 一度も受け付けていなければ、切る接続も無い
    if (this.host === undefined) await store.peers.delete(id);
    else await this.host.revoke(id);
  }

  private async resume(): Promise<void> {
    const { store, access } = await this.parts();
    const saved = await store.machines.list();
    if (saved.length > 0) {
      const self = { crypto: this.d.sys.crypto, identity: await store.identity() };
      for (const m of saved) this.connect(self, m);
    }
    if (this.closed === undefined) await access.start();
  }

  private async shut(): Promise<void> {
    this.machines.close();
    await this.stopAccepting();
  }

  // 保存データが壊れていたら、理由の分かる文にする(素通しすると internal になり、利用者が手を打てないため)。
  private async open(): Promise<Parts> {
    const { sys } = this.d;
    let store: RemoteStore;
    try {
      store = await sys.openStore();
    } catch (e) {
      console.error("リモート接続の設定を読めません", { err: errorText(e) });
      throw new ConflictError(
        "リモート接続の設定を読めません。アプリを終えて、保存先の remote フォルダを確かめてください",
        { cause: e },
      );
    }
    const access = new Access(
      {
        released: sys.accessReleased,
        repo: store.access,
        clock: sys.clock,
        listen: async () => {
          const host = await this.newHost();
          return sys.listen((channel, login) => host.accept(channel, login));
        },
        expose: sys.expose,
        unexpose: sys.unexpose,
        setAccepting: (on) => this.host?.setAccepting(on),
        explain: async (e) => (this.core === undefined ? errorText(e) : (await this.core.marshal(e)).message),
      },
      await store.access.load(),
    );
    return { store, access };
  }

  private async openHost(): Promise<Host> {
    if (this.core === undefined) throw new Error("コアを始める前には受け付けられません");
    const { sys } = this.d;
    const { store } = await this.parts();
    this.host = new Host({
      self: { crypto: sys.crypto, identity: await store.identity() },
      name: sys.name,
      greeting: sys.greeting,
      peers: store.peers,
      endpoint: coreEndpoint(this.core),
      clock: sys.clock,
    });
    return this.host;
  }

  // 画面へ送る。窓ができる前と閉じたあとは送り先が投げるので、残して捨てる。
  private tell(send: () => void): void {
    try {
      send();
    } catch (e) {
      console.warn("画面へ、ほかの PC のことを送れません", { err: errorText(e) });
    }
  }
}

// WSL の一覧を取れなくても、設定の欄のほかの所は出す。
async function listDistros(distros: Distros | undefined): Promise<DistroView[]> {
  try {
    return (await distros?.list()) ?? [];
  } catch (e) {
    console.error("WSL の一覧を取れません", { err: errorText(e) });
    return [];
  }
}

// 相手の返したものが Result の形か。値の中身は、同じ版どうしなので確かめない。
function isResult(v: unknown): v is Result<unknown> {
  const r = (v ?? {}) as { ok?: unknown; error?: { code?: unknown; message?: unknown } | null };
  if (r.ok === true) return true;
  return r.ok === false && typeof r.error?.code === "string" && typeof r.error.message === "string";
}

// lazy は fn の結果を覚える。失敗は覚えず、次に呼ばれたときにやり直す。
function lazy<T>(fn: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => {
    made ??= fn().catch((e: unknown) => {
      made = undefined;
      throw e;
    });
    return made;
  };
}
