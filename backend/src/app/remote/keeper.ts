// 鍵の置き場所の錠、鍵、覚えた相手を持つ。Lock と Repository を使うのはここだけ。
// 別の tsumugi が使う置き場所を書かないように、錠を取る、読む、書く、錠を外す、を 1 本に並べる。
import { errorText } from "../../domain/errors";
import type { Fingerprint, KnownPeer } from "../../domain/remote/remote";
import { Serial } from "../internal/serial";
import type { Lock, Repository } from "./repository";
import type { Identity } from "./transport";

export class Keeper {
  private readonly repository: Repository;
  private readonly lock: Lock;
  private readonly serial = new Serial();
  // close と reset のたびに進める。その前に呼んだ仕事の結果は、持たない
  private epoch = 0;
  // 錠を取って読めたか。並びの中でだけ変える
  private held = false;
  private key: Identity | undefined;
  // 覚えた順
  private readonly known = new Map<Fingerprint, KnownPeer>();
  // 置き場所にある相手。並びの中でだけ変える。known は close と reset でその場で空になるので、
  // その前に呼んだ保存が、前の役を失わないように別に持つ
  private readonly stored = new Map<Fingerprint, KnownPeer>();

  constructor(repository: Repository, lock: Lock) {
    this.repository = repository;
    this.lock = lock;
  }

  get identity(): Identity | undefined {
    return this.key;
  }

  peers(): readonly KnownPeer[] {
    return [...this.known.values()];
  }

  find(f: Fingerprint): KnownPeer | undefined {
    return this.known.get(f);
  }

  // 錠を取って読む。別の tsumugi が持っていれば "busy"。投げるときは、錠を外している。
  // close か reset と入れ違いになったら何も持たない(返す値は使わない)。
  open(): Promise<"open" | "busy"> {
    const epoch = this.epoch;
    return this.serial.run(async () => {
      if (epoch !== this.epoch) return "busy";
      // もう一度読んで失敗すると、錠を外したのに書けてしまう
      if (this.held) return "open";
      try {
        if (!(await this.lock.acquire())) return "busy";
        if (epoch !== this.epoch) return "busy";
        const saved = await this.repository.load();
        for (const p of saved.peers) this.stored.set(p.fingerprint, p);
        if (epoch === this.epoch) {
          this.held = true;
          this.key = saved.identity;
          for (const p of saved.peers) this.known.set(p.fingerprint, p);
        }
        return "open";
      } catch (e) {
        await this.lock.release();
        throw e;
      }
    });
  }

  // 持っているものをこの場で捨てる。錠は、先に呼んだ仕事が終わってから外す。
  close(): void {
    this.epoch++;
    this.key = undefined;
    this.known.clear();
    this.serial
      .run(async () => {
        this.held = false;
        this.stored.clear();
        await this.lock.release();
      })
      .catch((e: unknown) => console.warn("リモート接続の錠を外せません", { err: errorText(e) }));
  }

  // 鍵と相手をこの場で手放し、先に呼んだ仕事のあとで記録を消す。読めずに錠を外したあとでも、取り直して消す。
  // 消せたら、錠を持ったまま、空の置き場所を開いている。別の tsumugi が持っていれば、何も消さずに "busy"。
  // 投げるときは錠を外し、次の open が残っているものを読み直す。
  reset(): Promise<"cleared" | "busy"> {
    this.epoch++;
    this.key = undefined;
    this.known.clear();
    return this.serial.run(async () => {
      try {
        if (!this.held && !(await this.lock.acquire())) return "busy";
        await this.repository.clear();
        this.held = true;
        this.stored.clear();
        return "cleared";
      } catch (e) {
        this.held = false;
        this.stored.clear();
        await this.lock.release();
        throw e;
      }
    });
  }

  // 呼んだ仕事が全部終わるのを待つ。reject しない。
  settled(): Promise<void> {
    return this.serial.run(async () => {});
  }

  // 鍵が無ければ create で作り、保存できてから持つ。
  ensureIdentity(create: () => Identity): Promise<Identity> {
    return this.write(async (epoch) => {
      // close か reset のあとは鍵を捨てているので、ここで見ないと、もう 1 つ作ろうとする
      if (epoch !== this.epoch) throw new Error("鍵は手放したあとです");
      if (this.key !== undefined) return this.key;
      const key = create();
      await this.repository.saveIdentity(key);
      if (epoch === this.epoch) this.key = key;
      return key;
    });
  }

  // その時の記録を merge に渡して、返った記録を保存する。
  save(f: Fingerprint, merge: (old: KnownPeer | undefined) => KnownPeer): Promise<void> {
    return this.write(async (epoch) => {
      const p = merge(this.stored.get(f));
      await this.repository.savePeer(p);
      this.stored.set(f, p);
      if (epoch === this.epoch) this.known.set(f, p);
    });
  }

  remove(f: Fingerprint): Promise<void> {
    return this.write(async (epoch) => {
      await this.repository.removePeer(f);
      this.stored.delete(f);
      if (epoch === this.epoch) this.known.delete(f);
    });
  }

  private write<T>(fn: (epoch: number) => Promise<T>): Promise<T> {
    const epoch = this.epoch;
    return this.serial.run(async () => {
      if (!this.held) throw new Error("鍵の置き場所を開いていません");
      return fn(epoch);
    });
  }
}
