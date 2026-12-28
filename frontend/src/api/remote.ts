// リモート接続の要求。契約(backend/src/rpc/remote.ts)の要求を RemoteApi のメソッドに写し、
// 手元以外の PC の Api を remoteCall で組み立てる。electrobun.ts と同じく、request を受け取るので偽物でテストできる
import type { RemoteRequests } from "../../../backend/src/rpc/remote";
import type { Api, MachineView, PairingView, RemoteSettingsView } from "./client";
import { createElectrobunApi, type Request, unwrap } from "./electrobun";

// bun へ 1 つ要求を送り、結果を待つ
export type RemoteRequest = <M extends keyof RemoteRequests>(
  method: M,
  params: RemoteRequests[M]["params"],
) => Promise<RemoteRequests[M]["response"]>;

// どれも手元の PC の bun が受ける
export interface RemoteApi {
  // 触れる PC。先頭は手元の PC
  machines(): Promise<MachineView[]>;
  remoteSettings(): Promise<RemoteSettingsView>;
  setRemoteAccess(on: boolean): Promise<void>;
  // この PC を操作する PC に入れてもらうコードを出す。前のコードは無効になる
  startPairing(): Promise<PairingView>;
  // host は相手の PC の Tailscale の名前
  pairMachine(host: string, code: string): Promise<void>;
  removeMachine(id: string): Promise<void>;
  revokePeer(id: string): Promise<void>;
  setDistro(name: string, on: boolean): Promise<void>;
}

export function createRemoteApi(request: RemoteRequest): RemoteApi {
  return {
    machines: () => unwrap(request("machines", undefined)),
    remoteSettings: () => unwrap(request("remoteSettings", undefined)),
    setRemoteAccess: (on) => unwrap(request("setRemoteAccess", { on })),
    startPairing: () => unwrap(request("startPairing", undefined)),
    pairMachine: (host, code) => unwrap(request("pairMachine", { host, code })),
    removeMachine: (id) => unwrap(request("removeMachine", { id })),
    revokePeer: (id) => unwrap(request("revokePeer", { id })),
    setDistro: (name, on) => unwrap(request("setDistro", { name, on })),
  };
}

// 手元以外の PC の Api。URL は操作している PC のブラウザで開くので、openUrl だけは手元に送る
export function createMachineApi(request: RemoteRequest, local: Api, machine: string): Api {
  const call = async (method: string, params: unknown) => {
    const result = await request("remoteCall", { machine, method, params });
    // どの PC の失敗かを持たせる(届いたか分からないとき、その PC の画面を取り直す)
    return result.ok ? result : { ok: false, error: { ...result.error, machine } };
  };
  // remoteCall は相手が返した Result をそのまま返すので、method と結果の対応は TsumugiRPC と同じ
  return { ...createElectrobunApi(call as Request), openUrl: local.openUrl };
}
