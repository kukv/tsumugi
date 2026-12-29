// 別の PC とつなぐ鍵(identity.json)と、覚えた相手(peers.json)の保存。
// 投げるエラーの文と cause に、鍵、証明書、相手の名前とアドレス、ファイルの中身を入れない。
// JSON.parse、zod、node:crypto のエラーは入力を含みうるので、cause にしない。
import { createPrivateKey, X509Certificate } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type * as appremote from "../../app/remote/repository";
import type { Identity } from "../../app/remote/transport";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as remote from "../../domain/remote/remote";
import { code, type FileOps, nodeFileOps, replaceFile, wrap } from "./files";
import * as schema from "./schema";

const identityFile = "identity.json";
const peersFile = "peers.json";

// identity.json の version を除いた中身。
const identityRow = z.object({ key: z.string(), cert: z.string() });

// peers.json の version を除いた中身。行は 1 件ずつ読む。
const peersRow = z.object({ peers: z.array(z.unknown()) });

const peerFields = { fingerprint: z.string(), name: z.string() };
const peerRow = z.discriminatedUnion("side", [
  z.object({ ...peerFields, side: z.literal("host") }),
  z.object({ ...peerFields, side: z.literal("joiner"), address: z.string() }),
]);
type PeerRow = z.infer<typeof peerRow>;
const peerEntries = schema.entries(peerRow, toPeer);
type PeerEntry = schema.Entry<PeerRow>;

// 名前は、ファイルを書き換えられても見えない文字が画面に出ないように、受けたときと同じに整える。
function toPeer(row: PeerRow): remote.KnownPeer {
  const fingerprint = remote.newFingerprint(row.fingerprint);
  const name = remote.cleanName(row.name);
  return row.side === "host"
    ? { side: row.side, fingerprint, name }
    : { side: row.side, fingerprint, name, address: remote.newAddress(row.address) };
}

function toRow(p: remote.KnownPeer): PeerRow {
  const { fingerprint, name } = p;
  return p.side === "host"
    ? { fingerprint, name, side: p.side }
    : { fingerprint, name, side: p.side, address: p.address };
}

// 行の指紋。読めない行も、指紋の文字列があれば返す。
function fingerprintOf(e: PeerEntry): string | undefined {
  return "row" in e ? e.row.fingerprint : schema.textOf(e, "fingerprint");
}

function damaged(name: string, what: string): Error {
  return new Error(`${name} が壊れています: ${what}`);
}

// version 1 の JSON を読み、中身を shape で確かめる。
function decode<S extends z.ZodType>(name: string, text: string, shape: S): z.infer<S> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw damaged(name, "JSON ではありません");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw damaged(name, "形が違います");
  if (!("version" in value) || value.version !== 1) throw damaged(name, "version が 1 ではありません");
  const parsed = shape.safeParse(value);
  if (!parsed.success) throw damaged(name, "形が違います");
  return parsed.data;
}

function checkPair(i: Identity): void {
  let paired: boolean;
  try {
    paired = new X509Certificate(i.cert).checkPrivateKey(createPrivateKey(i.key));
  } catch {
    throw damaged(identityFile, "鍵か証明書を読めません");
  }
  if (!paired) throw damaged(identityFile, "鍵と証明書が組になっていません");
}

type State = { readonly identity: Identity | undefined; readonly entries: readonly PeerEntry[] };

// RemotePeersRepository は app/remote の Repository の実装。dir は remote/ のフォルダ。
// どの操作も先に全部を読み、壊れていれば何も書かずに投げる。
export class RemotePeersRepository implements appremote.Repository {
  private readonly dir: fspath.Abs;
  private readonly io: FileOps;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(dir: fspath.Abs, io: FileOps = nodeFileOps) {
    this.dir = dir;
    this.io = io;
  }

  load(): Promise<appremote.Saved> {
    return this.locked(async () => {
      const { identity, entries } = await this.read();
      // 同じ指紋の行は、あとのものを使う
      const peers = new Map(schema.rowsOf(entries).map((r) => [r.fingerprint, toPeer(r)]));
      return { identity, peers: [...peers.values()] };
    });
  }

  saveIdentity(i: Identity): Promise<void> {
    return this.locked(async () => {
      const { identity } = await this.read();
      if (identity !== undefined) throw new ConflictError(`${identityFile} は既にあります`);
      await this.write(identityFile, { version: 1, key: i.key, cert: i.cert });
    });
  }

  savePeer(p: remote.KnownPeer): Promise<void> {
    return this.locked(async () => {
      const { identity, entries } = await this.read();
      // 鍵の無いまま相手を書くと、次から読めなくなる
      if (identity === undefined) throw new ConflictError(`${identityFile} がありません`);
      // 同じ指紋の行は、読めないものも含めて、最初の位置の 1 行にする
      const same = (e: PeerEntry) => fingerprintOf(e) === p.fingerprint;
      const found = entries.findIndex(same);
      const next = entries.filter((e) => !same(e));
      next.splice(found < 0 ? next.length : found, 0, { row: toRow(p) });
      await this.writePeers(next);
    });
  }

  removePeer(f: remote.Fingerprint): Promise<void> {
    return this.locked(async () => {
      const { entries } = await this.read();
      const next = entries.filter((e) => fingerprintOf(e) !== f);
      if (next.length < entries.length) await this.writePeers(next);
    });
  }

  // 読み書きを呼んだ順に 1 本で並べる。
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }

  private path(name: string): string {
    return this.dir.join(name).toString();
  }

  // ファイルが無ければ undefined。行き先の無いリンクは「無い」にしない(新しい鍵や記録で置き換えてしまう)。
  private async readText(name: string): Promise<string | undefined> {
    try {
      return await readFile(this.path(name), "utf8");
    } catch (e) {
      const absent = () =>
        lstat(this.path(name)).then(
          () => false,
          (l: unknown) => code(l) === "ENOENT",
        );
      if (code(e) === "ENOENT" && (await absent())) return undefined;
      throw new Error(`${name} を読めません: ${String(code(e))}`, { cause: e });
    }
  }

  private async read(): Promise<State> {
    const identityText = await this.readText(identityFile);
    let identity: Identity | undefined;
    if (identityText !== undefined) {
      identity = decode(identityFile, identityText, identityRow);
      checkPair(identity);
    }
    const peersText = await this.readText(peersFile);
    if (peersText === undefined) return { identity, entries: [] };
    const { peers } = decode(peersFile, peersText, peersRow);
    if (identity === undefined && peers.length > 0) {
      throw new Error(`${peersFile} に相手の記録があるのに、${identityFile} がありません`);
    }
    return { identity, entries: schema.parse(peerEntries, peers) };
  }

  private writePeers(entries: readonly PeerEntry[]): Promise<void> {
    return this.write(peersFile, { version: 1, peers: schema.toJSON(entries) });
  }

  // Windows では権限の指定が効かない。
  private async write(name: string, value: unknown): Promise<void> {
    const dir = this.dir.toString();
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      // 前に落ちて残った一時ファイルは権限が広いことがあるので、消してから作る
      await rm(`${this.path(name)}.tmp`, { force: true });
    } catch (e) {
      throw wrap(`${name} を書けません`, e);
    }
    await replaceFile(this.io, this.path(name), JSON.stringify(value), name);
  }
}
