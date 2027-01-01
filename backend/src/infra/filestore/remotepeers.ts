// 別の PC とつなぐ鍵(identity.json)と、覚えた相手(peers.json)の保存。
// 投げるエラーの文と cause に、鍵、証明書、相手の名前とアドレス、ファイルの中身を入れない。
// JSON.parse、zod、node:crypto のエラーは入力を含みうるので、cause にしない。
// message にはパスも入れない(OS の失敗は、前置きと番号だけにする)。
import { createPrivateKey, X509Certificate } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type * as appremote from "../../app/remote/repository";
import type { Identity } from "../../app/remote/transport";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as remote from "../../domain/remote/remote";
import { code, type FileOps, nodeFileOps, replaceFile } from "./files";
import * as schema from "./schema";

const identityFile = "identity.json";
const peersFile = "peers.json";
export const lockFile = "lock.db";

export type SetMode = (path: string, mode: number) => Promise<void>;

// OS の失敗の文はパスが入るので、前置きと番号だけにする。
function osError(prefix: string, e: unknown): Error {
  const c = code(e);
  return new Error(`${prefix}: ${typeof c === "string" ? c : "不明"}`, { cause: e });
}

// 鍵の置き場所を使う前の確かめ。フォルダか中のファイルがリンク(junction も)なら、何も変えずに投げる。
// Windows 以外では、あるものの権限を、フォルダは 0700、ファイルは 0600 に直す。直せなければ投げる。
export async function secureRemoteDir(dir: fspath.Abs, setMode: SetMode = chmod): Promise<void> {
  // label は文の頭。ファイル名のあとは空白を入れる
  // 書きかけ(.tmp)にも、鍵や相手の記録が残りうる
  const files = [identityFile, `${identityFile}.tmp`, peersFile, `${peersFile}.tmp`, lockFile];
  const targets = [
    { label: "鍵の置き場所", path: dir.toString(), mode: 0o700 },
    ...files.map((n) => ({ label: `${n} `, path: dir.join(n).toString(), mode: 0o600 })),
  ];
  const found = [];
  for (const t of targets) {
    let info;
    try {
      info = await lstat(t.path);
    } catch (e) {
      if (code(e) === "ENOENT") continue;
      throw osError(`${t.label}を読めません`, e);
    }
    if (info.isSymbolicLink()) throw new Error(`${t.label}がリンクになっています`);
    found.push({ ...t, info });
  }
  if (process.platform === "win32") return;
  for (const t of found) {
    // ファイルの位置にフォルダがあるなど、種類が違えば触らない(読み書きで失敗する)
    if (t.info.isDirectory() !== (t.mode === 0o700) || (t.info.mode & 0o777) === t.mode) continue;
    try {
      await setMode(t.path, t.mode);
    } catch (e) {
      throw osError(`${t.label}の権限を直せません`, e);
    }
  }
}

// identity.json の version を除いた中身。
const identityRow = z.object({ key: z.string(), cert: z.string() });

// peers.json の version を除いた中身。行は 1 件ずつ読む。
const peersRow = z.object({ peers: z.array(z.unknown()) });

const peerFields = { fingerprint: z.string(), name: z.string() };
// 送信の許可はオンの行にだけ書く。書き出す順を保つため、行の最後に置く
const acceptsSend = z.boolean().optional();
const peerRow = z.discriminatedUnion("side", [
  // host はコードを出した側の役がある行。コードを入れた役もあれば address を持つ
  z.object({ ...peerFields, side: z.literal("host"), address: z.string().optional(), acceptsSend }),
  z.object({ ...peerFields, side: z.literal("joiner"), address: z.string(), acceptsSend }),
]);
type PeerRow = z.infer<typeof peerRow>;
const peerEntries = schema.entries(peerRow, toPeer);
type PeerEntry = schema.Entry<PeerRow>;

// 名前は、ファイルを書き換えられても見えない文字が画面に出ないように、受けたときと同じに整える。
function toPeer(row: PeerRow): remote.KnownPeer {
  const fingerprint = remote.newFingerprint(row.fingerprint);
  const name = remote.cleanName(row.name);
  const allowed = row.acceptsSend === true;
  if (row.side === "joiner") {
    return { fingerprint, name, issued: false, address: remote.newAddress(row.address), acceptsSend: allowed };
  }
  const address = row.address === undefined ? undefined : remote.newAddress(row.address);
  return { fingerprint, name, issued: true, address, acceptsSend: allowed };
}

function toRow(p: remote.KnownPeer): PeerRow {
  const { fingerprint, name } = p;
  const allowed = p.acceptsSend ? { acceptsSend: true } : {};
  if (!p.issued) return { fingerprint, name, side: "joiner", address: p.address, ...allowed };
  return p.address === undefined
    ? { fingerprint, name, side: "host", ...allowed }
    : { fingerprint, name, side: "host", address: p.address, ...allowed };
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
// どの操作も先にリンクと権限を確かめる。clear のほかは全部を読み、壊れていれば何も書かずに投げる。
export class RemotePeersRepository implements appremote.Repository {
  private readonly dir: fspath.Abs;
  private readonly io: FileOps;
  private readonly setMode: SetMode;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(dir: fspath.Abs, io: FileOps = nodeFileOps, setMode: SetMode = chmod) {
    this.dir = dir;
    this.io = io;
    this.setMode = setMode;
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

  clear(): Promise<void> {
    return this.locked(async () => {
      await secureRemoteDir(this.dir, this.setMode);
      // 書きかけ、相手、鍵の順に消す。途中で失敗しても鍵が残るので、読める形のまま、もう一度試せる。
      // 錠のファイルは、消すと錠が効かなくなるので残す
      for (const name of [`${peersFile}.tmp`, `${identityFile}.tmp`, peersFile, identityFile]) {
        try {
          await rm(this.path(name), { force: true });
        } catch (e) {
          throw osError(`${name} を消せません`, e);
        }
      }
    });
  }

  // 読み書きを呼んだ順に 1 本で並べる。
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    // 結果を残すと、読んだ秘密鍵を持ち続ける
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private path(name: string): string {
    return this.dir.join(name).toString();
  }

  // ファイルが無ければ undefined。行き先の無いリンクは、先の secureRemoteDir が断る。
  private async readText(name: string): Promise<string | undefined> {
    try {
      return await readFile(this.path(name), "utf8");
    } catch (e) {
      if (code(e) === "ENOENT") return undefined;
      throw osError(`${name} を読めません`, e);
    }
  }

  private async read(): Promise<State> {
    await secureRemoteDir(this.dir, this.setMode);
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
      throw osError(`${name} を書けません`, e);
    }
    let renaming = false;
    const io: FileOps = {
      writeFile: this.io.writeFile,
      rename: (from, to) => {
        renaming = true;
        return this.io.rename(from, to);
      },
    };
    try {
      await replaceFile(io, this.path(name), JSON.stringify(value), name);
    } catch (e) {
      // replaceFile の文には OS の文(パス入り)が入るので、OS のエラーから作り直す
      throw osError(`${name} を${renaming ? "置き換えられません" : "書けません"}`, (e as Error).cause);
    }
  }
}
