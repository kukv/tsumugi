import { describe, expect, it } from "vitest";
import type { RemoteRequests } from "../../../backend/src/rpc/remote";
import { fakeApi } from "../testing/fakeApi";
import { ApiError } from "./client";
import { createMachineApi, createRemoteApi, type RemoteApi, type RemoteRequest } from "./remote";

// 偽の request。どの要求にも response を返し、呼ばれた引数を残す
function fakeRequest(response: RemoteRequests[keyof RemoteRequests]["response"]) {
  const calls: [string, unknown][] = [];
  const request: RemoteRequest = async (method, params) => {
    calls.push([method, params]);
    return response as never;
  };
  return { request, calls };
}

type Case<K extends keyof RemoteApi> = {
  args: Parameters<RemoteApi[K]>;
  params: RemoteRequests[K]["params"];
  value: Extract<RemoteRequests[K]["response"], { ok: true }>["value"];
};

// RemoteApi のメソッドごとの引数と、bun へ送る params、bun が返す値。引数の値はどれも違うので、取り違えると落ちる
const wiring: { [K in keyof RemoteApi]: Case<K> } = {
  machines: {
    args: [],
    params: undefined,
    value: [{ id: "local", kind: "local", name: "macbook", via: "", state: "online", version: "1" }],
  },
  remoteSettings: {
    args: [],
    params: undefined,
    value: { ready: true, on: true, problem: "", peers: [], distros: [] },
  },
  setRemoteAccess: { args: [true], params: { on: true }, value: undefined },
  startPairing: { args: [], params: undefined, value: { code: "K7QM2X9R", expiresAt: "2026-12-29T00:05:00Z" } },
  pairMachine: {
    args: ["win-desktop", "K7QM2X9R"],
    params: { host: "win-desktop", code: "K7QM2X9R" },
    value: undefined,
  },
  removeMachine: { args: ["m-win"], params: { id: "m-win" }, value: undefined },
  revokePeer: { args: ["p1"], params: { id: "p1" }, value: undefined },
  setDistro: { args: ["Ubuntu", true], params: { name: "Ubuntu", on: true }, value: undefined },
};

describe("リモート接続の要求の結線", () => {
  it.each(Object.entries(wiring))("%s", async (name, c) => {
    const { request, calls } = fakeRequest({ ok: true, value: c.value } as never);
    const api = createRemoteApi(request);
    const got: unknown = await Reflect.apply(Reflect.get(api, name), api, c.args);
    expect(calls).toEqual([[name, c.params]]);
    expect(got).toEqual(c.value);
  });
});

describe("createMachineApi", () => {
  it("要求を remoteCall に包み、相手の返した値を返す", async () => {
    const { request, calls } = fakeRequest({ ok: true, value: "done" });
    const api = createMachineApi(request, fakeApi(), "m-win");
    expect(await api.send("a1", "進めて", ["f1"])).toBe("done");
    expect(await api.tree()).toBe("done");
    expect(calls).toEqual([
      [
        "remoteCall",
        { machine: "m-win", method: "send", params: { agentId: "a1", text: "進めて", attachments: ["f1"] } },
      ],
      ["remoteCall", { machine: "m-win", method: "tree", params: undefined }],
    ]);
  });

  it("失敗には、code と message に加えて PC の ID を持たせる", async () => {
    const message = "届いたか分かりません。画面を見て確かめてください";
    const { request } = fakeRequest({ ok: false, error: { code: "unknown_outcome", message } });
    const error = await createMachineApi(request, fakeApi(), "m-win")
      .interrupt("a1")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "unknown_outcome", message, machine: "m-win" });
  });

  it("URL は相手に送らず、手元で開く", async () => {
    const opened: string[] = [];
    const local = fakeApi({ openUrl: async (url) => void opened.push(url) });
    const { request, calls } = fakeRequest({ ok: true, value: undefined });
    await createMachineApi(request, local, "m-win").openUrl("https://example.com/");
    expect(opened).toEqual(["https://example.com/"]);
    expect(calls).toEqual([]);
  });
});
