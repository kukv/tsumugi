import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as remote from "../../domain/remote/remote";
import { settle } from "../apptest/settle";
import type { Dialer } from "./channel";
import * as handshake from "./handshake";
import type { Self } from "./handshake";
import { captureLogs, channels, crypto, login, newSelf, World } from "./helpers.test";
import { Mailbox } from "./mailbox";
import { pairMachine } from "./pair";

let w: World;
const logs = captureLogs();
beforeEach(() => {
  w = new World();
});
afterEach(() => w.host.setAccepting(false));

const pair = (code: string, dialer: Dialer = w.dialer, self: Self = w.client): Promise<remote.Machine> =>
  pairMachine(
    { self, name: remote.newDeviceName("client-pc"), machines: w.machines, clock: w.clock },
    dialer,
    "server.example.ts.net",
    code,
  );

const refused = "いまの状態ではできません: コードが違うか、期限が切れています";
const unreachable = "いまの状態ではできません: 相手の PC につながりません";

// code と違う、形の正しいコード。
const wrong = (code: remote.Code): string => (code.toString()[0] === "A" ? "B" : "A") + code.toString().slice(1);

describe("ペアリング", () => {
  test("コードが合えば互いに記録し、そのままつながる", async () => {
    const { code } = w.host.startPairing();
    // 小文字と区切りは直して受ける
    const typed = `${code.toString().slice(0, 4)}-${code.toString().slice(4)} `.toLowerCase();
    const machine = await pair(typed);
    expect(machine).toEqual({
      id: crypto.peerID(w.server.identity.publicKey),
      name: remote.newDeviceName("server-pc"),
      key: w.server.identity.publicKey,
      host: "server.example.ts.net",
    });
    expect(w.machines.items).toEqual([machine]);
    expect(w.peers.items).toEqual([
      {
        id: crypto.peerID(w.client.identity.publicKey),
        name: remote.newDeviceName("client-pc"),
        key: w.client.identity.publicKey,
        login,
      },
    ]);
    w.connector().start();
    await settle();
    expect(w.states).toEqual(["connecting", "online 1"]);
    expect(logs()).not.toContain(code.toString());
    expect(logs()).not.toContain(login);
    // つながった記録は残るが、PC の名前は残さない
    expect(logs()).toContain("ほかの PC がつながりました");
    expect(logs()).not.toMatch(/client-pc|server-pc/);
  });

  test("使ったコードは、もう使えない", async () => {
    const { code } = w.host.startPairing();
    await pair(code.toString());
    await expect(pair(code.toString(), w.dialer, newSelf())).rejects.toThrow(refused);
    expect(w.peers.items).toHaveLength(1);
  });

  test("同じコードが並んで届いても、通るのは 1 つだけ", async () => {
    const { code } = w.host.startPairing();
    const all = await Promise.allSettled([1, 2, 3].map(() => pair(code.toString(), w.dialer, newSelf())));
    expect(all.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    expect(w.peers.items).toHaveLength(1);
  });

  test("期限の切れたコードと、出し直す前のコードは使えない", async () => {
    const old = w.host.startPairing().code.toString();
    const { code } = w.host.startPairing();
    await expect(pair(old)).rejects.toThrow(refused);
    await w.clock.advance(remote.codeLifetimeMs);
    await expect(pair(code.toString())).rejects.toThrow(refused);
    expect([w.peers.items, w.machines.items]).toEqual([[], []]);
  });

  test("5 回間違えたら、正しいコードも通らない。並べて試しても同じ", async () => {
    const { code } = w.host.startPairing();
    const tries = await Promise.allSettled(Array.from({ length: 5 }, () => pair(wrong(code), w.dialer, newSelf())));
    expect(tries.every((r) => r.status === "rejected")).toBe(true);
    await expect(pair(code.toString())).rejects.toThrow(refused);
    expect(w.peers.items).toEqual([]);
  });

  test("コードを出していなければ、重い計算をせずに断る", async () => {
    let stretched = 0;
    const stretch = spyOn(crypto, "stretch").mockImplementation(async () => {
      stretched++;
      return new Uint8Array(32);
    });
    try {
      await expect(pair("ABCDEFGH")).rejects.toThrow(refused);
    } finally {
      stretch.mockRestore();
    }
    // つなぐ側の 1 回だけ
    expect(stretched).toBe(1);
  });

  test("利用者名の無い接続は断る", async () => {
    w.login = undefined;
    await expect(pair(w.host.startPairing().code.toString())).rejects.toThrow(refused);
    expect(w.peers.items).toEqual([]);
  });

  test("間の者が公開鍵を自分のものに差し替えると、どちらも記録しない", async () => {
    const middle = newSelf().identity.publicKey;
    const swap = (t: string): string[] => {
      const m = JSON.parse(t) as { t: string };
      return [m.t === "hello" ? JSON.stringify({ ...m, key: middle }) : t];
    };
    for (const tap of [{ up: swap }, { down: swap }]) {
      w = new World();
      w.tap = tap;
      expect(await pair(w.host.startPairing().code.toString()).catch(() => "failed")).toBe("failed");
      expect([w.peers.items, w.machines.items]).toEqual([[], []]);
    }
  });

  test("コードを知らない者が相手の代わりに待っていて、自分の鍵で正しく署名しても、記録しない", async () => {
    // 照らし合わせを飛ばし、当てずっぽうのコードで返事をする
    const impostor: Self = { ...newSelf(), crypto: { ...crypto, checkMac: () => true } };
    const answer = async (box: Mailbox): Promise<void> => {
      const v = await handshake.greetClient(box, impostor);
      if (!v.ok) throw new Error(v.reason);
      const got = await handshake.receiveProof(box, impostor, v);
      if (!got.ok) throw new Error(got.reason);
      const confirm = await handshake.checkCode(impostor, v, got.proof, remote.Code.parse("ZZZZZZZZ"));
      confirm?.(box, remote.newDeviceName("server-pc"));
    };
    let answered: Promise<void> | undefined;
    const dialer: Dialer = {
      dial: () => {
        const { client, server } = channels();
        answered = answer(new Mailbox(server));
        return Promise.resolve(client);
      },
    };
    await expect(pair("ABCDEFGH", dialer)).rejects.toThrow(refused);
    await answered;
    expect(w.machines.items).toEqual([]);
  });

  test("コードそのものは、通信路に出ない", async () => {
    const seen: string[] = [];
    w.tap = { up: (t) => (seen.push(t), [t]), down: (t) => (seen.push(t), [t]) };
    const { code } = w.host.startPairing();
    await pair(code.toString());
    expect(seen.join("")).not.toContain(code.toString());
  });

  test("形の違うコードは、つなぐ前に断る", async () => {
    await expect(pair("ABC")).rejects.toThrow("入力が正しくありません: コードは英数字 8 文字です");
    expect(w.dials).toBe(0);
  });

  test("つながらないときと、返事の無いまま 30 秒過ぎたとき", async () => {
    w.reachable = false;
    await expect(pair("ABCDEFGH")).rejects.toThrow(unreachable);
    const silent = pair("ABCDEFGH", { dial: () => Promise.resolve(channels().client) });
    const got = silent.catch((e: Error) => e.message);
    await w.clock.advance(30_000);
    expect(await got).toContain("接続が途中で切れました");
  });

  test("相手が許可したあとで切れたら、相手の PC の一覧も確かめるよう知らせる", async () => {
    // 最後の返事だけを落として切る
    w.tap.down = (t) => {
      if ((JSON.parse(t) as { t: string }).t !== "paired") return [t];
      w.cut();
      return [];
    };
    const e = await pair(w.host.startPairing().code.toString()).catch((err: Error) => err.message);
    expect(e).toBe(
      "いまの状態ではできません: 接続が途中で切れました。やり直さないときは、相手の PC の「この PC を操作できる PC」にこの PC が残っていないか確かめてください",
    );
    expect(w.peers.items).toHaveLength(1);
    expect(w.machines.items).toEqual([]);
  });

  test.each([
    ["受け付けをオフにした", () => w.host.setAccepting(false)],
    ["許可を取り消した", (id: remote.PeerID) => w.host.revoke(id)],
    ["相手が切れた", () => w.cut()],
  ])("許可の保存を待つあいだに%sら、許可を残さない", async (_name, during) => {
    const gate = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<remote.PeerID>();
    const save = w.peers.save.bind(w.peers);
    w.peers.save = async (peer) => {
      saving.resolve(peer.id);
      await gate.promise;
      await save(peer);
    };
    const got = pair(w.host.startPairing().code.toString()).catch(() => "failed");
    await during(await saving.promise);
    gate.resolve();
    expect(await got).toBe("failed");
    await settle();
    expect(w.peers.items).toEqual([]);
  });

  test("つながらない理由の文には相手の名前が入りうるので、ログには種類だけを残す", async () => {
    const dialer: Dialer = { dial: () => Promise.reject(new Error("wss://himitsu.example.ts.net につなげません")) };
    await expect(pair("ABCDEFGH", dialer)).rejects.toThrow(unreachable);
    w.connector({ dialer }).start();
    await settle();
    expect(logs()).toContain("PC につながっていません");
    expect(logs()).not.toContain("himitsu");
  });
});
