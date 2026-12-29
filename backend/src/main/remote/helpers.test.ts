// リモート接続のテストで共有する補助。テストは置かない。
import type { Channel } from "../../app/remote/channel";
import { channels, crypto, FakeClock } from "../../app/remote/helpers.test";
import * as fspath from "../../domain/fspath/fspath";
import * as remote from "../../domain/remote/remote";
import * as remotestore from "../../infra/remotestore/remotestore";
import type { RemoteSystem } from "./system";

export const login = "taro@example.com";

// Net は偽の tailnet。公開している PC にだけつながる。
export class Net {
  private readonly open = new Map<string, (channel: Channel, login: string | undefined) => void>();
  readonly exposed = new Set<string>();
  private readonly live = new Set<Channel>();
  // tailscale serve が付ける利用者名
  login: string | undefined = login;
  // tailscale コマンドを流した回数と、待ち受けた回数
  commands = 0;
  listens = 0;

  // 名前が host の PC の RemoteSystem。dir は状態の置き場所。
  system(host: string, dir: string, over: Partial<RemoteSystem> = {}): RemoteSystem {
    let ids = 0;
    return {
      accessReleased: true,
      clock: new FakeClock(),
      crypto,
      greeting: { version: "1", boot: `boot-${host}-${globalThis.crypto.randomUUID()}` },
      name: remote.newDeviceName(host),
      newID: () => `${host}-${++ids}`,
      openStore: () => remotestore.open(fspath.newAbs(dir)),
      listen: async (onChannel) => {
        this.listens++;
        this.open.set(host, onChannel);
        return {
          close: async () => {
            this.open.delete(host);
          },
        };
      },
      expose: async (mark) => {
        this.commands++;
        await mark();
        this.exposed.add(host);
      },
      unexpose: async () => {
        this.commands++;
        this.exposed.delete(host);
        return true;
      },
      fullName: async (short) => {
        this.commands++;
        return `${short}.example.ts.net`;
      },
      dialer: (to) => ({
        dial: async () => {
          const name = to.replace(".example.ts.net", "");
          const accept = this.exposed.has(name) ? this.open.get(name) : undefined;
          if (accept === undefined) throw new Error("届かない");
          const { client, server } = channels();
          this.live.add(client);
          accept(server, this.login);
          return client;
        },
      }),
      ...over,
    };
  }

  // 今ある通信路を全部切る。
  cut(): void {
    for (const c of this.live) c.close();
    this.live.clear();
  }
}

// fakeRemote は、何も保存しておらず、どこにもつながらない RemoteSystem。
export function fakeRemote(): RemoteSystem {
  const none = async (): Promise<never> => {
    throw new Error("使わないはずです");
  };
  return new Net().system("local-pc", "/", {
    openStore: async () => ({
      identity: none,
      peers: { list: async () => [], save: none, delete: none },
      machines: { list: async () => [], save: none, delete: none },
      access: { load: async () => ({ on: false, exposed: false }), save: none },
    }),
  });
}
