// リモート接続の鍵と相手を、状態の置き場所の下の remote/ に置く。
//   identity.json  この PC の秘密鍵
//   peers.json     この PC の操作を許した相手
//   machines.json  この PC からつなぐ相手
//   access.json    ほかの PC からの接続を受け付けるか
// どれも初めて書くときに作るので、リモート接続を使わなければ remote/ はできない。
// 本人だけが読めるようにする(フォルダは 0700、ファイルは 0600)。
// Windows では権限の値が効かないので、利用者のフォルダから継ぐ ACL に頼る。
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Identity } from "../../app/remote/crypto";
import type { AccessRepository, AccessState, MachineRepository, PeerRepository } from "../../app/remote/deps";
import { errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as remote from "../../domain/remote/remote";
import { newPrivateKey, openIdentity } from "./crypto";

export { nodeCrypto } from "./crypto";

const dirPerm = 0o700;
const filePerm = 0o600;

export type RemoteStore = {
  // この PC の鍵。初めてなら作る。
  readonly identity: () => Promise<Identity>;
  readonly peers: PeerRepository;
  readonly machines: MachineRepository;
  readonly access: AccessRepository;
};

// open は stateDir の下の remote/ を読む。まだ無ければ、何も書かない。
// 壊れていれば投げる。黙って作り直すと、許した相手とつなぐ相手を気づかないうちに失うため。
export async function open(stateDir: fspath.Abs): Promise<RemoteStore> {
  const dir = stateDir.join("remote");
  await tighten(dir.toString(), dirPerm).catch((e: unknown) => {
    if (!isMissing(e)) throw e;
  });
  const [identity, peers, machines, access] = await Promise.all([
    loadIdentity(dir.join("identity.json").toString()),
    loadList(dir.join("peers.json").toString(), "peers.json", (row) =>
      remote.newPeer({
        id: text(row, "id"),
        name: text(row, "name"),
        key: text(row, "key"),
        login: text(row, "login"),
      }),
    ),
    loadList(dir.join("machines.json").toString(), "machines.json", (row) =>
      remote.newMachine({
        id: text(row, "id"),
        name: text(row, "name"),
        key: text(row, "key"),
        host: text(row, "host"),
      }),
    ),
    loadAccess(dir.join("access.json").toString()),
  ]);
  return { identity, peers, machines, access };
}

// 同時に頼まれても、鍵は 1 つだけ作る。
async function loadIdentity(path: string): Promise<() => Promise<Identity>> {
  const saved = await readJSON(path, "identity.json");
  if (saved === undefined) {
    let made: Promise<Identity> | undefined;
    const make = async (): Promise<Identity> => {
      const privateKey = newPrivateKey();
      await replace(path, { version: 1, privateKey });
      return openIdentity(privateKey);
    };
    return () => {
      made ??= make().catch((e: unknown) => {
        // 書けなかったら、次に頼まれたときに作り直す
        made = undefined;
        throw e;
      });
      return made;
    };
  }
  try {
    const identity = openIdentity(text(saved, "privateKey"));
    return () => Promise.resolve(identity);
  } catch (e) {
    throw broken("identity.json", e);
  }
}

async function loadList<T extends { readonly id: remote.PeerID }>(
  path: string,
  name: string,
  parse: (row: unknown) => T,
): Promise<ListFile<T>> {
  const saved = await readJSON(path, name);
  if (saved === undefined) return new ListFile<T>(path, []);
  try {
    const items = field(saved, "items");
    if (!Array.isArray(items)) throw new Error("一覧がありません");
    return new ListFile<T>(path, items.map(parse));
  } catch (e) {
    throw broken(name, e);
  }
}

async function loadAccess(path: string): Promise<AccessRepository> {
  const saved = await readJSON(path, "access.json");
  let state: AccessState = { on: false, exposed: false };
  if (saved !== undefined) {
    const [on, exposed] = [field(saved, "on"), field(saved, "exposed")];
    if (typeof on !== "boolean" || typeof exposed !== "boolean") {
      throw new Error("access.json が壊れています: 設定がありません");
    }
    state = { on, exposed };
  }
  return {
    load: () => Promise.resolve(state),
    save: async (next) => {
      await replace(path, { version: 1, on: next.on, exposed: next.exposed });
      state = next;
    },
  };
}

// ListFile は一覧 1 つ分のファイル。書き込みは 1 本の Promise の列で並べ、書けたときだけ反映する。
class ListFile<T extends { readonly id: remote.PeerID }> {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly path: string,
    private items: readonly T[],
  ) {}

  list(): Promise<readonly T[]> {
    return this.locked(async () => this.items);
  }

  save(item: T): Promise<void> {
    return this.update((items) => [...items.filter((i) => i.id !== item.id), item]);
  }

  delete(id: remote.PeerID): Promise<void> {
    return this.update((items) => items.filter((i) => i.id !== id));
  }

  private update(fn: (items: readonly T[]) => readonly T[]): Promise<void> {
    return this.locked(async () => {
      const next = fn(this.items);
      await replace(this.path, { version: 1, items: next });
      this.items = next;
    });
  }

  private locked<R>(fn: () => Promise<R>): Promise<R> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }
}

function field(row: unknown, key: string): unknown {
  return (row as Record<string, unknown> | null | undefined)?.[key];
}

function text(row: unknown, key: string): string {
  const v = field(row, key);
  if (typeof v !== "string") throw new Error(`${key} がありません`);
  return v;
}

function broken(name: string, e: unknown): Error {
  return new Error(`${name} が壊れています: ${errorText(e)}`, { cause: e });
}

// 無ければ undefined。JSON の誤りの文には中身の一部が入ることがあるので、秘密鍵を漏らさないよう cause にも載せない。
async function readJSON(path: string, name: string): Promise<unknown> {
  let raw: string;
  try {
    await tighten(path, filePerm);
    raw = await readFile(path, "utf8");
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw new Error(`${name} を読めません: ${errorText(e)}`, { cause: e });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`${name} が壊れています: JSON として読めません`);
  }
}

function isMissing(e: unknown): boolean {
  return (e as { code?: unknown }).code === "ENOENT";
}

// 本人のほかにも開いていれば、閉じる。
async function tighten(path: string, perm: number): Promise<void> {
  if (process.platform === "win32") return;
  if (((await stat(path)).mode & 0o077) !== 0) await chmod(path, perm);
}

// 一時ファイルに書いてから置き換える。フォルダが無ければ作る。前に残った一時ファイルの権限を継がないよう、消してから新しく作る。
async function replace(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true, mode: dirPerm });
    await rm(tmp, { force: true });
    await writeFile(tmp, JSON.stringify(value, null, 2), { mode: filePerm, flag: "wx" });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error(`リモート接続の情報を保存できません: ${errorText(e)}`, { cause: e });
  }
}
