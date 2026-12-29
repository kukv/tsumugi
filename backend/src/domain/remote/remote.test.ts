import { describe, expect, test } from "bun:test";
import type { RemotePushes, RemoteRequests } from "../../rpc/remote";
import type { TsumugiRPC } from "../../rpc/schema";
import { ValidationError } from "../errors";
import * as remote from "./remote";

// 契約に操作を足したら、ここに「通す(once / repeat)」か「通さない(undefined)」かを書くまで型検査が落ちる。
// 書かなくても、一覧(operations.ts)に足すまでほかの PC からは届かない。
const requests = {
  tree: "repeat",
  warnings: "repeat",
  repos: "repeat",
  createWorkspace: "once",
  createTask: "once",
  timeline: "repeat",
  commands: "repeat",
  rewrite: "once",
  models: "repeat",
  appliedModel: "repeat",
  setModel: "once",
  addAttachment: "once",
  removeAttachment: "once",
  attachmentData: "repeat",
  send: "once",
  interrupt: "once",
  respondPermission: "once",
  answerQuestion: "once",
  changes: "repeat",
  pullRequest: "repeat",
  requestPullRequest: "once",
  renameTask: "once",
  checkClose: "repeat",
  closeTask: "once",
  discardTask: "once",
  archiveTask: "once",
  restoreTask: "once",
  closeAgent: "once",
  reopenAgent: "once",
  setViewing: "repeat",
  closeWorkspace: "once",
  openPolicy: undefined,
  policy: "repeat",
  savePolicy: "once",
  setSpecReview: "once",
  setSandbox: undefined,
  renameWorkspace: "once",
  settings: "repeat",
  saveLocations: "once",
  checkLocation: "repeat",
  suggestedRepoRoot: "repeat",
  pickFolder: undefined,
  openUrl: undefined,
  planUsage: "repeat",
  contextUsage: "repeat",
} satisfies Record<keyof TsumugiRPC["bun"]["requests"], remote.Access | undefined>;

// リモート接続の設定は、どれもほかの PC から触らせない
const settings = {
  machines: undefined,
  remoteCall: undefined,
  remoteSettings: undefined,
  setRemoteAccess: undefined,
  startPairing: undefined,
  pairMachine: undefined,
  removeMachine: undefined,
  revokePeer: undefined,
  setDistro: undefined,
} satisfies Record<keyof RemoteRequests, undefined>;

const messages = {
  agentEvent: true,
  agentStatus: true,
  taskChanged: true,
  attentionOpen: false,
  windowFrame: false,
  notice: true,
  withdraw: true,
  badge: true,
} satisfies Record<keyof TsumugiRPC["webview"]["messages"] | keyof RemotePushes, boolean>;

test("ほかの PC に許す操作とメッセージが、契約と合っている", () => {
  for (const [method, access] of Object.entries({ ...requests, ...settings })) {
    expect({ method, access: remote.accessOf(method) }).toEqual({ method, access });
  }
  for (const [name, allowed] of Object.entries(messages)) {
    expect({ name, allowed: remote.isPushAllowed(name) }).toEqual({ name, allowed });
  }
});

describe("相手の値", () => {
  test("公開鍵は 32 バイトの base64url で、書き方が 1 通りのものだけを受ける", () => {
    const key = "A".repeat(43);
    expect(remote.newPublicKey(key)).toBe(key as remote.PublicKey);
    // 末尾の余りのビットが 0 でないもの、長さ違い、base64 の文字
    for (const bad of [`${"A".repeat(42)}B`, "A".repeat(42), "A".repeat(44), `+${"A".repeat(42)}`, `${key}\n`]) {
      expect(() => remote.newPublicKey(bad)).toThrow("入力が正しくありません: 公開鍵の形が正しくありません");
    }
  });

  test("名前は前後の空白を除き、空、長すぎるもの、制御文字と向きを変える文字を断る", () => {
    expect(remote.newDeviceName(" 書斎の Mac ")).toBe("書斎の Mac" as remote.DeviceName);
    expect(remote.newDeviceName("😀".repeat(64)).length).toBe(128);
    for (const bad of ["", "  ", "a".repeat(65), "a\nb", "a\u202eb", "a\u2028b"]) {
      expect(() => remote.newDeviceName(bad)).toThrow(ValidationError);
    }
  });
});
