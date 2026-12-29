import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import * as remote from "../../domain/remote/remote";
import { newPrivateKey, nodeCrypto, openIdentity } from "./crypto";
import { open } from "./remotestore";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-remotestore-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const state = () => fspath.newAbs(dir);
const at = (...names: string[]): string => path.join(dir, "remote", ...names);
const mode = (p: string): number => statSync(p).mode & 0o777;

function newPeer(name: string): remote.Peer {
  const { publicKey } = openIdentity(newPrivateKey());
  return remote.newPeer({ id: nodeCrypto.peerID(publicKey), name, key: publicKey, login: "taro@example.com" });
}

describe("保存", () => {
  test("鍵と相手は、開き直しても同じ", async () => {
    const first = await open(state());
    await first.identity();
    const [a, b] = [newPeer("a"), newPeer("b")];
    await Promise.all([first.peers.save(a), first.peers.save(b)]);
    const renamed = { ...a, name: remote.newDeviceName("a2") };
    await first.peers.save(renamed);
    await first.peers.delete(b.id);
    const machine = remote.newMachine({ id: a.id, name: "m", key: a.key, host: "m.example.ts.net" });
    await first.machines.save(machine);

    const again = await open(state());
    const [mine, reread] = [await first.identity(), await again.identity()];
    expect(reread.publicKey).toBe(mine.publicKey);
    expect(nodeCrypto.verify(mine.publicKey, "x", reread.sign("x"))).toBe(true);
    expect(await again.peers.list()).toEqual([renamed]);
    expect(await again.machines.list()).toEqual([machine]);
  });

  test("開いて読むだけでは何も作らず、同時に頼まれても鍵は 1 つ", async () => {
    const store = await open(state());
    expect(await Promise.all([store.peers.list(), store.machines.list(), store.access.load()])).toEqual([
      [],
      [],
      { on: false, exposed: false },
    ]);
    expect(readdirSync(dir)).toEqual([]);
    const [a, b] = await Promise.all([store.identity(), store.identity()]);
    expect(a.publicKey).toBe(b.publicKey);
    expect((await (await open(state())).identity()).publicKey).toBe(a.publicKey);
  });

  test("受け付けの設定は、開き直しても同じ", async () => {
    await (await open(state())).access.save({ on: true, exposed: true });
    expect(await (await open(state())).access.load()).toEqual({ on: true, exposed: true });
  });

  test("壊れていたら投げ、鍵を作り直さない。エラーに中身を載せない", async () => {
    await (await open(state())).identity();
    for (const [name, text, message] of [
      ["identity.json", "secret-text", "identity.json が壊れています: JSON として読めません"],
      ["identity.json", '{"privateKey":"c2VjcmV0"}', "identity.json が壊れています: 秘密鍵の形が正しくありません"],
      ["peers.json", '{"items":[{"id":1}]}', "peers.json が壊れています: id がありません"],
      ["access.json", '{"on":true}', "access.json が壊れています: 設定がありません"],
      ["machines.json", "null", "machines.json が壊れています: 一覧がありません"],
    ] as const) {
      writeFileSync(at(name), text);
      await expect(open(state())).rejects.toThrow(message);
      expect(readFileSync(at(name), "utf8")).toBe(text);
      rmSync(at(name));
    }
  });

  test("保存に失敗したら、相手の一覧を変えない", async () => {
    const store = await open(state());
    // フォルダを作れないようにする
    writeFileSync(at(), "");
    await expect(store.peers.save(newPeer("a"))).rejects.toThrow("リモート接続の情報を保存できません");
    expect(await store.peers.list()).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("本人だけが読める権限で置き、ゆるければ直す", async () => {
    mkdirSync(at(), { mode: 0o755 });
    chmodSync(at(), 0o755);
    // 前に残った、だれでも読める一時ファイル
    writeFileSync(at("identity.json.tmp"), "", { mode: 0o644 });
    const store = await open(state());
    expect(mode(at())).toBe(0o700);
    await store.identity();
    await store.peers.save(newPeer("a"));
    expect(readdirSync(at()).sort()).toEqual(["identity.json", "peers.json"]);
    for (const f of readdirSync(at())) expect(mode(at(f))).toBe(0o600);

    chmodSync(at("identity.json"), 0o644);
    await open(state());
    expect(mode(at("identity.json"))).toBe(0o600);
  });
});

describe("nodeCrypto", () => {
  test("両側が同じ秘密になり、使えない公開鍵では undefined", () => {
    const [a, b] = [nodeCrypto.ephemeral(), nodeCrypto.ephemeral()];
    expect(a.agree(b.publicKey)).toEqual(b.agree(a.publicKey) as Uint8Array);
    expect(a.agree(remote.newPublicKey("A".repeat(43)))).toBeUndefined();
  });

  test("鍵か番号か中身が違えば開かない", () => {
    const [key, other] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
    const sealed = nodeCrypto.seal(key, 7, new TextEncoder().encode("本文"));
    expect(new TextDecoder().decode(nodeCrypto.open(key, 7, sealed))).toBe("本文");
    expect(nodeCrypto.open(key, 8, sealed)).toBeUndefined();
    expect(nodeCrypto.open(other, 7, sealed)).toBeUndefined();
    expect(nodeCrypto.open(key, 7, sealed.slice(4))).toBeUndefined();
    expect(nodeCrypto.open(key, 7, "")).toBeUndefined();
  });

  test("形の崩れた署名と HMAC は、投げずに false", () => {
    const { publicKey } = openIdentity(newPrivateKey());
    const key = new Uint8Array(32);
    expect(nodeCrypto.verify(publicKey, "x", "!")).toBe(false);
    expect(nodeCrypto.checkMac(key, "x", "")).toBe(false);
    expect(nodeCrypto.checkMac(key, "x", nodeCrypto.mac(key, "x"))).toBe(true);
  });

  test("scrypt は、コードか塩が違えば別の鍵になる", async () => {
    const [a, same, code, salt] = await Promise.all([
      nodeCrypto.stretch("ABCDEFGH", "s"),
      nodeCrypto.stretch("ABCDEFGH", "s"),
      nodeCrypto.stretch("ABCDEFGJ", "s"),
      nodeCrypto.stretch("ABCDEFGH", "t"),
    ]);
    expect(a).toHaveLength(32);
    expect(same).toEqual(a);
    expect(code).not.toEqual(a);
    expect(salt).not.toEqual(a);
  });
});
