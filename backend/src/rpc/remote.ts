// リモートセッション(別の PC と WSL のタスクを触る)の、画面と bun の間の契約。
// 手元の画面と bun は LocalRPC でつなぐ。TsumugiRPC(schema.ts)は、手元でもほかの PC でも同じ操作だけを持つ。
// 設計は docs/superpowers/specs/2026-12-29-remote-session-design.md。
import type { Result, TsumugiRPC } from "./schema";

// localMachine は手元の PC の ID。
export const localMachine = "local";

export type MachineKind = "local" | "remote" | "wsl";

// incompatible はアプリの版が違う、denied は相手が許していない(許可を取り消された)。
export type MachineState = "connecting" | "online" | "offline" | "incompatible" | "denied";

// MachineView は触れる PC(手元と WSL を含む)。
// name は見出しに出す名前。via は中継する PC の ID で、直につないでいれば ""。
// version は相手のアプリの版で、まだ分からなければ ""。
export type MachineView = {
  id: string;
  kind: MachineKind;
  name: string;
  via: string;
  state: MachineState;
  version: string;
};

// PeerView は、この PC の操作を許した相手。
export type PeerView = { id: string; name: string };

// DistroView は WSL のディストリビューション。on は tsumugi で使うか。
export type DistroView = { name: string; on: boolean };

// RemoteSettingsView は手元の PC のリモート接続の設定。on は、ほかの PC からの接続を受け付けるか。
// ready は、この版で受け付けを使えるか。false で distros も空なら、画面は欄ごと出さない。
// problem は、on なのに接続を受けられていない理由か、on でないのに公開を消せていない理由か、保存した設定を読めない理由。無ければ ""。
export type RemoteSettingsView = {
  ready: boolean;
  on: boolean;
  problem: string;
  peers: PeerView[];
  distros: DistroView[];
};

// PairingView はペアリングのコード。expiresAt は期限(ISO 8601)。
export type PairingView = { code: string; expiresAt: string };

type Request<Params, Value> = { params: Params; response: Result<Value> };

// RemoteRequests は画面から bun への要求。どれも手元の PC の bun が受ける。
export type RemoteRequests = {
  // 先頭は手元の PC
  machines: Request<undefined, MachineView[]>;
  // 手元以外の PC への要求。method と params は TsumugiRPC の要求と同じで、相手が返した Result をそのまま返す。
  // つながっていなければ unavailable、送ったあとに切れて結果が分からなければ unknown_outcome
  remoteCall: Request<{ machine: string; method: string; params: unknown }, unknown>;
  remoteSettings: Request<undefined, RemoteSettingsView>;
  setRemoteAccess: Request<{ on: boolean }, void>;
  // 操作される側で、1 回だけ使えるコードを出す。前のコードは無効になる
  startPairing: Request<undefined, PairingView>;
  // 操作する側で、相手の PC の名前(Tailscale の名前)とコードを渡す
  pairMachine: Request<{ host: string; code: string }, void>;
  // つなぐ相手を外す
  removeMachine: Request<{ id: string }, void>;
  // この PC の操作の許可を取り消す。つながっていれば切る
  revokePeer: Request<{ id: string }, void>;
  setDistro: Request<{ name: string; on: boolean }, void>;
};

// RemoteMessages は bun から画面へのメッセージ。
export type RemoteMessages = {
  // PC が増えた・減った・状態が変わった。画面は machines を取り直す
  machineChanged: { id: string };
  // 手元以外の PC から届いたメッセージ。name と payload は TsumugiRPC の webview.messages と同じ
  remoteEvent: { machine: string; name: string; payload: unknown };
  // 手元以外の PC の返事待ちの通知が押された。窓を前に出してから送る。画面はその PC の確認の位置を開く
  remoteAttentionOpen: { machine: string; taskId: string; agentId: string; requestId: string };
};

// LocalRPC は、手元の画面と bun の間の契約の全部。
export type LocalRPC = {
  bun: {
    requests: TsumugiRPC["bun"]["requests"] & RemoteRequests;
    messages: TsumugiRPC["bun"]["messages"];
  };
  webview: {
    requests: TsumugiRPC["webview"]["requests"];
    messages: TsumugiRPC["webview"]["messages"] & RemoteMessages;
  };
};

// RemotePushes は、つないだ相手から届くもののうち、画面ではなくつなぐ側の bun が受けるもの。
export type RemotePushes = {
  // 返事待ちの通知。title と body は OS の通知に出す文
  notice: { taskId: string; agentId: string; requestId: string; title: string; body: string };
  // 通知を出した確認に、返事が済んだ
  withdraw: { taskId: string; agentId: string; requestId: string };
  // 返事待ちの件数
  badge: { count: number };
};
