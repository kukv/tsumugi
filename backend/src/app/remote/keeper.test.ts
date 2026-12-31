import { describe, expect, test } from "bun:test";
import * as remote from "../../domain/remote/remote";
import { settle } from "../apptest/settle";
import { Keeper } from "./keeper";
import { Gate, MemoryLock, MemoryRepository } from "./remotetest/fake";

const fingerprint = remote.newFingerprint("ab".repeat(32));
const peer = remote.withIssued(undefined, fingerprint, "相手");
const address = remote.newAddress("192.0.2.10");

function setup() {
  const repository = new MemoryRepository();
  const lock = new MemoryLock();
  let made = 0;
  const create = () => ({ key: `private-key-${++made}`, cert: `certificate-${made}` });
  return { repository, lock, create, keeper: new Keeper(repository, lock) };
}

describe("鍵", () => {
  test("同時に 2 つ呼ばれても 1 つだけ作り、開き直しても同じ鍵になる", async () => {
    const { repository, lock, create, keeper } = setup();
    await keeper.open();
    const [first, second] = await Promise.all([keeper.ensureIdentity(create), keeper.ensureIdentity(create)]);
    expect(second).toBe(first);
    expect(repository.identitySaves).toBe(1);

    const reopened = new Keeper(repository, lock);
    await reopened.open();
    expect(await reopened.ensureIdentity(create)).toBe(first);
  });

  test("閉じたあとに順が来た呼び出しは、鍵を作らない", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    repository.saveGate = new Gate();
    const saving = keeper.save(fingerprint, () => peer);
    const later = keeper.ensureIdentity(create);
    later.catch(() => {});
    await settle();
    keeper.close();
    repository.saveGate.open();
    await saving;
    await expect(later).rejects.toThrow("鍵の置き場所を閉じました");
    expect(create().key).toBe("private-key-2");
  });

  test("鍵の保存の途中で閉じたら、持たない", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    repository.saveGate = new Gate();
    const made = keeper.ensureIdentity(create);
    await settle();
    keeper.close();
    repository.saveGate.open();
    await made;
    expect(keeper.identity).toBeUndefined();
  });

  test("保存できなければ持たず、次は作り直す", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    repository.failIdentity = true;
    await expect(keeper.ensureIdentity(create)).rejects.toThrow("identity.json を書けません: ENOSPC");
    expect(keeper.identity).toBeUndefined();
    repository.failIdentity = false;
    expect((await keeper.ensureIdentity(create)).key).toBe("private-key-2");
  });
});

describe("覚えた相手", () => {
  const addIssued = (old: remote.KnownPeer | undefined) => remote.withIssued(old, fingerprint, "相手");
  const addAddress = (old: remote.KnownPeer | undefined) => remote.withAddress(old, fingerprint, "相手", address);
  const both = { fingerprint, name: "相手", issued: true, address } as const;

  test("保存は、呼んだ順に、その時の記録に足す", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    repository.saveGate = new Gate();
    const saved = [keeper.save(fingerprint, addIssued), keeper.save(fingerprint, addAddress)];
    repository.saveGate.open();
    await Promise.all(saved);
    expect([keeper.find(fingerprint), repository.peers.get(fingerprint)]).toEqual([both, both]);
  });

  test("閉じる前に呼んだ保存は、閉じたあとに走っても、前の役を失わない", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    await keeper.save(fingerprint, addIssued);
    repository.saveGate = new Gate();
    const saved = [keeper.save(fingerprint, (old) => old!), keeper.save(fingerprint, addAddress)];
    await settle();
    keeper.close();
    repository.saveGate.open();
    await Promise.all(saved);
    expect(repository.peers.get(fingerprint)).toEqual(both);
  });

  test("両方の役を消したあとの保存は、消す前の役を引き継がない", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    await keeper.save(fingerprint, addIssued);
    await keeper.save(fingerprint, addAddress);
    await keeper.remove(fingerprint);
    await keeper.save(fingerprint, addIssued);
    expect([keeper.find(fingerprint), repository.peers.get(fingerprint)]).toEqual([peer, peer]);
  });
});

describe("錠", () => {
  test("取れなければ、鍵と記録を読まない", async () => {
    const { repository, lock, keeper } = setup();
    lock.busy = true;
    expect(await keeper.open()).toBe("busy");
    expect(repository.loads).toBe(0);
  });

  test("読めなければ錠を外して投げる", async () => {
    const { repository, lock, keeper } = setup();
    repository.failLoad = true;
    await expect(keeper.open()).rejects.toThrow("peers.json が壊れています");
    expect(lock.held).toBe(false);
  });

  test("錠を待つ間に閉じたら、読まずに外す", async () => {
    const { repository, lock, keeper } = setup();
    lock.gate = new Gate();
    const opened = keeper.open();
    await settle();
    keeper.close();
    lock.gate.open();
    await opened;
    await keeper.settled();
    expect(repository.loads).toBe(0);
    expect(lock.held).toBe(false);
  });

  test("読み込みの途中で閉じたら、中身を持たず、書かない", async () => {
    const { repository, create, keeper } = setup();
    repository.identity = create();
    repository.peers.set(fingerprint, peer);
    repository.loadGate = new Gate();
    const opened = keeper.open();
    await settle();
    keeper.close();
    repository.loadGate.open();
    await opened;
    expect([keeper.identity, keeper.peers()]).toEqual([undefined, []]);
    await expect(keeper.save(fingerprint, () => peer)).rejects.toThrow("鍵の置き場所を開いていません");
  });

  test("保存の途中で閉じたら、保存が終わってから外し、閉じたあとの中身は持たない", async () => {
    const { repository, lock, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    repository.saveGate = new Gate();
    const saved = keeper.save(fingerprint, () => peer);
    await settle();
    keeper.close();
    await settle();
    expect(lock.held).toBe(true);
    repository.saveGate.open();
    await saved;
    await keeper.settled();
    expect(lock.held).toBe(false);
    expect([...repository.peers.values()]).toEqual([peer]);
    expect([keeper.identity, keeper.peers()]).toEqual([undefined, []]);
  });

  test("外したあとは、書かずに投げる", async () => {
    const { repository, create, keeper } = setup();
    await keeper.open();
    await keeper.ensureIdentity(create);
    keeper.close();
    await expect(keeper.save(fingerprint, () => peer)).rejects.toThrow("鍵の置き場所を開いていません");
    expect(repository.peerSaves).toBe(0);
  });
});
