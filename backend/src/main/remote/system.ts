// リモート接続が使う、外に触れるもの。テストでは偽物に差し替える。
import { hostname } from "node:os";
import packageJSON from "../../../package.json";
import type { AccessDeps } from "../../app/remote/access";
import type { Channel, Dialer } from "../../app/remote/channel";
import type { Crypto } from "../../app/remote/crypto";
import type { Clock, Greeting } from "../../app/remote/deps";
import { ConflictError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import * as config from "../../infra/config/config";
import * as remotestore from "../../infra/remotestore/remotestore";
import { Tailscale } from "../../infra/tailscale/tailscale";
import { listen, WebSocketDialer } from "../../infra/websocket/websocket";
import { systemClock } from "./clock";

// ほかの PC からの接続の受け付けを、この版で使えるか。
// エージェントに鍵を読ませない保護を実機で確かめるまで false にする。確かめたら true にする(ここだけを変える)。
const accessReleased = false;

// 待ち受けと公開のポート。毎回変えると、前に残った公開を自分のものと見分けられないので、固定する。
const port = 47321;

export type RemoteSystem = {
  readonly accessReleased: boolean;
  readonly clock: Clock;
  readonly crypto: Crypto;
  readonly greeting: Greeting;
  readonly name: remote.DeviceName;
  readonly newID: () => string;
  readonly openStore: () => Promise<remotestore.RemoteStore>;
  // 手元だけで待ち受ける。login は tailscale serve が付けた利用者名
  readonly listen: (
    onChannel: (channel: Channel, login: string | undefined) => void,
  ) => Promise<{ close(): Promise<void> }>;
  // 待ち受けを tailnet に出す・消す
  readonly expose: AccessDeps["expose"];
  readonly unexpose: AccessDeps["unexpose"];
  // PC の名前だけから、証明書の効く長い名前を引く
  readonly fullName: (short: string) => Promise<string>;
  readonly dialer: (host: string) => Dialer;
};

// realRemote は本物の RemoteSystem。起動ごとの ID を持つので、アプリの起動で 1 つだけ作る。
export function realRemote(): RemoteSystem {
  const tailscale = new Tailscale();
  return {
    accessReleased,
    clock: systemClock,
    crypto: remotestore.nodeCrypto,
    greeting: { version: packageJSON.version, boot: crypto.randomUUID() },
    name: deviceName(hostname()),
    newID: () => crypto.randomUUID(),
    openStore: () => remotestore.open(config.appSupportDir()),
    listen: async (onChannel) => {
      try {
        return listen({ port, onChannel });
      } catch (e) {
        throw new ConflictError(`ポート ${port} で待ち受けられません。ほかのアプリが使っていないか確かめてください`, {
          cause: e,
        });
      }
    },
    expose: async (mark, signal) => {
      await tailscale.expose(port, port, mark, signal);
    },
    unexpose: () => tailscale.unexpose(port, port),
    fullName: (short) => tailscale.fullName(short),
    dialer: (host) => new WebSocketDialer(`wss://${host}:${port}`),
  };
}

// deviceName は相手に見せるこの PC の名前。OS のホスト名から作り、使えない名前なら決まった名前にする。
export function deviceName(host: string): remote.DeviceName {
  try {
    return remote.newDeviceName(host.replace(/\.local$/, ""));
  } catch {
    return remote.newDeviceName("PC");
  }
}
