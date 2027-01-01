import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConflictError, DomainError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { createIdentity, fingerprint } from "../remotelink/certificate";
import { type FileOps, nodeFileOps } from "./files";
import { RemotePeersRepository } from "./filestore";
import { abs, setup, tempDir } from "./helpers.test";

setup();

// 鍵はテストの中で作り、ファイルには置かない。
const own = createIdentity();
const other = createIdentity();

const fpA = remote.newFingerprint("a1".repeat(32));
const fpB = remote.newFingerprint("b2".repeat(32));
const host: remote.KnownPeer = {
  fingerprint: fpA,
  name: "windows-pc",
  issued: true,
  address: undefined,
  acceptsSend: false,
};
const joiner: remote.KnownPeer = {
  issued: false,
  fingerprint: fpB,
  name: "mac-pc",
  address: remote.newAddress("192.0.2.10"),
  acceptsSend: false,
};

// peers.json に書く行
const joinerRow = { fingerprint: fpB, name: "mac-pc", side: "joiner", address: "192.0.2.10" };

// まだ無い remote/ のパス。
const remoteDir = () => path.join(tempDir(), "remote");
const repo = (dir: string, io?: FileOps) => new RemotePeersRepository(abs(dir), io);
const identityJSON = (i = own) => JSON.stringify({ version: 1, key: i.key, cert: i.cert });
const peersJSON = (...peers: unknown[]) => JSON.stringify({ version: 1, peers });

function write(files: Record<string, string>): string {
  const dir = remoteDir();
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text, { mode: 0o600 });
  return dir;
}

// 試せるかどうかを、読み込むときに確かめる。作ったフォルダは消す。
function probe(attempt: (dir: string) => void): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-filestore-"));
  try {
    attempt(dir);
    return true;
  } catch {
    return false;
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
}
const canLink = probe((dir) => symlinkSync(path.join(dir, "none"), path.join(dir, "link"), "file"));
// 親の権限で mkdir を止められるか(Windows と root では止まらない)
const canDeny = probe((dir) => {
  chmodSync(dir, 0o500);
  let made = false;
  try {
    mkdirSync(path.join(dir, "x"));
    made = true;
  } catch {}
  if (made) throw new Error("止められない");
});

// p を読んだときに OS が返すコード。
function readCode(p: string): string {
  try {
    readFileSync(p);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? "";
  }
  throw new Error("読めてしまった");
}

// dir の中の全部。ディレクトリは undefined。リンクは行き先。
function snapshot(dir: string): Map<string, string | undefined> {
  return new Map(
    readdirSync(dir)
      .sort()
      .map((name) => {
        const p = path.join(dir, name);
        const info = lstatSync(p);
        if (info.isSymbolicLink()) return [name, `link:${readlinkSync(p)}`];
        return [name, info.isDirectory() ? undefined : readFileSync(p).toString("base64")];
      }),
  );
}

const rows = (dir: string) =>
  (JSON.parse(readFileSync(path.join(dir, "peers.json"), "utf8")) as { peers: unknown[] }).peers;

const failure = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

test("何も無ければ空を返し、フォルダを作らない。消すものが無ければ消しても作らない", async () => {
  const dir = remoteDir();
  expect(await repo(dir).load()).toEqual({ identity: undefined, peers: [] });
  await repo(dir).removePeer(fpA);
  expect(existsSync(dir)).toBe(false);
});

test("保存した鍵と相手を、別の実体で読み直せる", async () => {
  const dir = remoteDir();
  await repo(dir).saveIdentity(own);
  await repo(dir).savePeer(host);
  await repo(dir).savePeer(joiner);
  const got = await repo(dir).load();
  expect(got).toEqual({ identity: own, peers: [host, joiner] });
  expect(got.identity && fingerprint(got.identity)).toBe(fingerprint(own));
});

test("同じ指紋は置き換え、消せば無くなる", async () => {
  const dir = remoteDir();
  await repo(dir).saveIdentity(own);
  await repo(dir).savePeer(host);
  await repo(dir).savePeer(joiner);
  const renamed: remote.KnownPeer = { ...host, name: "new-pc" };
  await repo(dir).savePeer(renamed);
  expect((await repo(dir).load()).peers).toEqual([renamed, joiner]);
  await repo(dir).removePeer(fpA);
  expect((await repo(dir).load()).peers).toEqual([joiner]);
});

test("既にある鍵は上書きしない", async () => {
  const dir = remoteDir();
  await repo(dir).saveIdentity(own);
  const before = snapshot(dir);
  const err = await failure(repo(dir).saveIdentity(other));
  expect(err).toBeInstanceOf(ConflictError);
  expect((err as Error).message).toBe("いまの状態ではできません: identity.json は既にあります");
  expect(snapshot(dir)).toEqual(before);
});

test("鍵がまだ無ければ相手を保存せず、フォルダも作らない。鍵を保存したあとは通る", async () => {
  const dir = remoteDir();
  const r = repo(dir);
  const err = await failure(r.savePeer(joiner));
  expect(err).toBeInstanceOf(ConflictError);
  expect((err as Error).message).toBe("いまの状態ではできません: identity.json がありません");
  expect(existsSync(dir)).toBe(false);
  await r.saveIdentity(own);
  await r.savePeer(joiner);
  expect(await r.load()).toEqual({ identity: own, peers: [joiner] });
});

// Windows では権限の指定が効かない
test.skipIf(process.platform === "win32")("フォルダは 0700、ファイルは 0600 にする", async () => {
  const mode = (p: string) => statSync(p).mode & 0o777;
  const fresh = remoteDir();
  await repo(fresh).saveIdentity(own);
  await repo(fresh).savePeer(host);
  expect(mode(fresh)).toBe(0o700);
  expect(mode(path.join(fresh, "identity.json"))).toBe(0o600);
  expect(mode(path.join(fresh, "peers.json"))).toBe(0o600);

  // 前からある広い権限のフォルダと、落ちて残った一時ファイル
  const old = remoteDir();
  mkdirSync(old);
  chmodSync(old, 0o755);
  for (const name of ["identity.json.tmp", "peers.json.tmp"]) {
    writeFileSync(path.join(old, name), "x");
    chmodSync(path.join(old, name), 0o644);
  }
  await repo(old).saveIdentity(own);
  await repo(old).savePeer(host);
  expect(mode(old)).toBe(0o700);
  expect(mode(path.join(old, "identity.json"))).toBe(0o600);
  expect(mode(path.join(old, "peers.json"))).toBe(0o600);
});

describe("壊れていたら、読むのも保存も削除も投げ、何も書き換えない", () => {
  const stored = { fingerprint: fpA, name: "windows-pc", side: "joiner", address: "192.0.2.10" };
  const good = { "identity.json": identityJSON(), "peers.json": peersJSON(stored) };
  const identity = (text: string) => ({ ...good, "identity.json": text });
  const peers = (text: string) => ({ ...good, "peers.json": text });
  const broken = (name: string, what: string) => `${name} が壊れています: ${what}`;
  const cases: [string, Record<string, string>, string][] = [
    [
      "鍵の JSON が途中で切れている",
      identity(identityJSON().slice(0, -1)),
      broken("identity.json", "JSON ではありません"),
    ],
    ["鍵が JSON でない", identity(own.key), broken("identity.json", "JSON ではありません")],
    [
      "鍵の形が違う",
      identity(`{"version":1,"key":${JSON.stringify(own.key)}}`),
      broken("identity.json", "形が違います"),
    ],
    ["鍵が配列", identity(JSON.stringify([own.key])), broken("identity.json", "形が違います")],
    [
      "鍵の version が違う",
      identity(identityJSON().replace('"version":1', '"version":2')),
      broken("identity.json", "version が 1 ではありません"),
    ],
    [
      "鍵が PEM でない",
      identity(identityJSON({ key: own.key.slice(40), cert: own.cert })),
      broken("identity.json", "鍵か証明書を読めません"),
    ],
    [
      "証明書が PEM でない",
      identity(identityJSON({ key: own.key, cert: own.cert.slice(40) })),
      broken("identity.json", "鍵か証明書を読めません"),
    ],
    [
      "鍵と証明書が組でない",
      identity(identityJSON({ key: own.key, cert: other.cert })),
      broken("identity.json", "鍵と証明書が組になっていません"),
    ],
    ["相手が JSON でない", peers(good["peers.json"].slice(0, -1)), broken("peers.json", "JSON ではありません")],
    ["相手の一覧が無い", peers('{"version":1}'), broken("peers.json", "形が違います")],
    ["相手が null", peers("null"), broken("peers.json", "形が違います")],
    [
      "相手の version が違う",
      peers(good["peers.json"].replace('"version":1', '"version":"1"')),
      broken("peers.json", "version が 1 ではありません"),
    ],
    [
      "相手の記録があるのに鍵が無い",
      { "peers.json": good["peers.json"] },
      "peers.json に相手の記録があるのに、identity.json がありません",
    ],
  ];
  // 鍵と証明書の本文の 1 行目と、相手の名前とアドレス
  const secrets = [own.key, own.cert, other.cert].map((pem) => pem.split("\n")[1] ?? pem);
  const needles = [...secrets, "windows-pc", "192.0.2.10"];

  async function refuses(dir: string, message: string) {
    const before = snapshot(dir);
    const r = repo(dir);
    for (const op of [
      () => r.load(),
      () => r.saveIdentity(other),
      () => r.savePeer(joiner),
      () => r.removePeer(fpA),
      () => r.removePeer(fpB),
    ]) {
      const err = await failure(op());
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(DomainError);
      const { message: got, cause } = err as Error;
      expect(got).toBe(message);
      for (const needle of needles) {
        expect(Bun.inspect(err)).not.toContain(needle);
        expect(Bun.inspect(cause)).not.toContain(needle);
      }
    }
    expect(snapshot(dir)).toEqual(before);
  }

  test.each(cases)("%s", async (_, files, message) => {
    await refuses(write(files), message);
  });

  test.each(["identity.json", "peers.json"])("%s を読めない", async (name) => {
    const dir = write(Object.fromEntries(Object.entries(good).filter(([file]) => file !== name)));
    mkdirSync(path.join(dir, name));
    await refuses(dir, `${name} を読めません: ${readCode(path.join(dir, name))}`);
  });
});

test("相手の一覧が 0 件なら、鍵が無くても空として読む", async () => {
  const dir = write({ "peers.json": peersJSON() });
  expect(await repo(dir).load()).toEqual({ identity: undefined, peers: [] });
});

describe("読めない相手の行", () => {
  const fpC = remote.newFingerprint("c3".repeat(32));
  const unreadable = [
    { fingerprint: "zz", name: "windows-pc", side: "host", extra: 1 },
    { fingerprint: fpC, name: "windows-pc", side: "viewer" },
    { fingerprint: fpC, name: "windows-pc", side: "joiner" },
    { fingerprint: fpC, name: "windows-pc", side: "joiner", address: "192.0.2.10:80" },
    { fingerprint: fpC, side: "host" },
    null,
    "x",
  ];

  test("除いて返し、ほかの相手の保存と削除でも元のまま残る", async () => {
    const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(...unreadable) });
    expect((await repo(dir).load()).peers).toEqual([]);
    await repo(dir).savePeer(host);
    await repo(dir).savePeer(joiner);
    await repo(dir).removePeer(fpA);
    expect(rows(dir)).toEqual([...unreadable, joinerRow]);
  });

  test("同じ指紋を保存すれば置き換え、消せば一緒に消える", async () => {
    const row = { fingerprint: fpA, name: "windows-pc", side: "viewer" };
    const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(row) });
    await repo(dir).savePeer(host);
    expect(rows(dir)).toEqual([{ fingerprint: fpA, name: "windows-pc", side: "host" }]);
    writeFileSync(path.join(dir, "peers.json"), peersJSON(row));
    await repo(dir).removePeer(fpA);
    expect(rows(dir)).toEqual([]);
  });
});

test("同じ指紋の行が 2 つあれば、あとのものを使い、保存すれば 1 つにする", async () => {
  const older = { fingerprint: fpA, name: "old-pc", side: "host" };
  const newer = { fingerprint: fpA, name: "windows-pc", side: "host" };
  const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(older, newer) });
  expect((await repo(dir).load()).peers).toEqual([host]);
  await repo(dir).savePeer(host);
  expect(rows(dir)).toEqual([newer]);
});

test("書き換えられた名前は、通信で受けたときと同じに整えて読む", async () => {
  const row = { fingerprint: fpA, name: " win\u202edows-\u200bpc ", side: "host" };
  const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(row) });
  expect((await repo(dir).load()).peers).toEqual([host]);
});

test.each(["writeFile", "rename"] as const)("%s に失敗したら投げ、前の中身が残る", async (op) => {
  const dir = remoteDir();
  await repo(dir).saveIdentity(own);
  await repo(dir).savePeer(host);
  const failing = repo(dir, {
    ...nodeFileOps,
    // 書く途中で落ちた形にするため、writeFile は一部を書いてから投げる
    ...(op === "writeFile"
      ? {
          writeFile: async (p: string, data: string, mode: number) => {
            await nodeFileOps.writeFile(p, data.slice(0, 10), mode);
            throw new Error("disk full");
          },
        }
      : {
          rename: async () => {
            throw new Error("disk full");
          },
        }),
  });
  const what = { writeFile: "を書けません", rename: "を置き換えられません" }[op];
  await expect(failing.savePeer(joiner)).rejects.toThrow(new Error(`peers.json ${what}: 不明`));
  await expect(failing.removePeer(fpA)).rejects.toThrow(new Error(`peers.json ${what}: 不明`));
  expect(await repo(dir).load()).toEqual({ identity: own, peers: [host] });
  // 残った一時ファイルがあっても、次の保存は通る
  await repo(dir).savePeer(joiner);
  expect((await repo(dir).load()).peers).toEqual([host, joiner]);

  const empty = remoteDir();
  const first = repo(empty, {
    ...nodeFileOps,
    [op]: async () => {
      throw new Error("disk full");
    },
  });
  await expect(first.saveIdentity(own)).rejects.toThrow(new Error(`identity.json ${what}: 不明`));
  expect(await repo(empty).load()).toEqual({ identity: undefined, peers: [] });
});

// フォルダの用意と、残った一時ファイルの掃除の失敗。chmod の失敗は起こせないが、同じ包みの中にある
async function cannotWrite(dir: string) {
  const err = await failure(repo(dir).saveIdentity(own));
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(DomainError);
  const { message, cause } = err as Error;
  expect(cause).toBeInstanceOf(Error);
  expect(message).toBe(`identity.json を書けません: ${String((cause as NodeJS.ErrnoException).code)}`);
}

test.skipIf(!canDeny)("フォルダを作れなければ、書けないと投げる", async () => {
  const dir = remoteDir();
  const parent = path.dirname(dir);
  chmodSync(parent, 0o500);
  try {
    await cannotWrite(dir);
  } finally {
    chmodSync(parent, 0o700);
  }
});

test("残った一時ファイルを消せなければ、書けないと投げる", async () => {
  const dir = remoteDir();
  mkdirSync(path.join(dir, "identity.json.tmp"), { recursive: true });
  await cannotWrite(dir);
});

const mode = (p: string) => statSync(p).mode & 0o777;
const stored = () => ({
  "identity.json": identityJSON(),
  "identity.json.tmp": identityJSON(),
  "peers.json": peersJSON(toStored),
  "peers.json.tmp": peersJSON(toStored),
  "lock.db": "",
});
const toStored = { fingerprint: fpA, name: "windows-pc", side: "host" };

// 5 つの操作。
const operations = (r: ReturnType<typeof repo>) => [
  () => r.load(),
  () => r.saveIdentity(other),
  () => r.savePeer(joiner),
  () => r.removePeer(fpA),
  () => r.clear(),
];

async function allRefuse(r: ReturnType<typeof repo>, message: string) {
  for (const op of operations(r)) {
    const err = await failure(op());
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainError);
    expect((err as Error).message).toBe(message);
  }
}

// Windows では権限に触れない
describe.skipIf(process.platform === "win32")("読むときの権限", () => {
  // フォルダを 0755、ファイルを 0644 にした置き場所
  function open(files: Record<string, string>): string {
    const dir = write(files);
    chmodSync(dir, 0o755);
    for (const name of Object.keys(files)) chmodSync(path.join(dir, name), 0o644);
    return dir;
  }

  test("広い権限は、読むだけでもフォルダを 0700、ファイルを 0600 に直す", async () => {
    const dir = open(stored());
    expect(await repo(dir).load()).toEqual({ identity: own, peers: [host] });
    expect(mode(dir)).toBe(0o700);
    for (const name of Object.keys(stored())) expect(mode(path.join(dir, name))).toBe(0o600);
  });

  test("直っていれば、権限を変えない", async () => {
    const dir = write(stored());
    chmodSync(dir, 0o700);
    const changed: string[] = [];
    const r = new RemotePeersRepository(abs(dir), nodeFileOps, async (p) => {
      changed.push(p);
    });
    await r.load();
    expect(changed).toEqual([]);
  });

  // 読んでいれば「壊れています」になる中身にする
  test.each([
    ["鍵の置き場所の", ""],
    ["identity.json の", "identity.json"],
  ])("%s権限を直せなければ、読まずに投げる", async (label, name) => {
    const dir = write({ "identity.json": "broken" });
    chmodSync(dir, name === "" ? 0o755 : 0o700);
    chmodSync(path.join(dir, "identity.json"), 0o644);
    const r = new RemotePeersRepository(abs(dir), nodeFileOps, async (p) => {
      throw Object.assign(new Error(`EPERM: operation not permitted, chmod '${p}'`), { code: "EPERM" });
    });
    await allRefuse(r, `${label}権限を直せません: EPERM`);
  });
});

describe("リンクは断る", () => {
  const files = ["identity.json", "identity.json.tmp", "peers.json", "peers.json.tmp", "lock.db"];
  // フォルダへのリンク。Windows では junction(権限が要らない)
  const linkDir = (target: string, link: string) => symlinkSync(target, link, "junction");

  test("フォルダがリンクなら断り、リンク先の中身も権限も一覧も変えない", async () => {
    const real = write(stored());
    chmodSync(real, 0o755);
    const link = path.join(path.dirname(real), "link");
    linkDir(real, link);
    const before = { entries: snapshot(real), mode: mode(real) };
    await allRefuse(repo(link), "鍵の置き場所がリンクになっています");
    expect({ entries: snapshot(real), mode: mode(real) }).toEqual(before);
  });

  test.skipIf(!canLink).each(files)("%s がリンクなら断り、何も変えない", async (name) => {
    const all = stored();
    const dir = write(all);
    const target = path.join(path.dirname(dir), "target");
    writeFileSync(target, all[name as keyof typeof all]);
    rmSync(path.join(dir, name));
    symlinkSync(target, path.join(dir, name), "file");
    // ほかの広い権限も直さない
    chmodSync(dir, 0o755);
    chmodSync(target, 0o644);
    const others = files.filter((f) => f !== name).map((f) => path.join(dir, f));
    for (const p of others) chmodSync(p, 0o644);
    const paths = [dir, target, ...others];
    const state = () => ({ entries: snapshot(dir), target: readFileSync(target, "utf8"), modes: paths.map(mode) });
    const before = state();
    await allRefuse(repo(dir), `${name} がリンクになっています`);
    expect(state()).toEqual(before);
  });

  test("行き先の無いフォルダのリンクを断り、行き先を作らない", async () => {
    const link = remoteDir();
    const target = path.join(path.dirname(link), "gone");
    linkDir(target, link);
    await allRefuse(repo(link), "鍵の置き場所がリンクになっています");
    expect(existsSync(target)).toBe(false);
  });

  // 「無い」とみなすと、saveIdentity と savePeer がリンクを新しいファイルで置き換える
  test.skipIf(!canLink).each(files)("%s が行き先の無いリンクでも断る", async (name) => {
    const dir = write({});
    const target = path.join(dir, "..", "gone");
    symlinkSync(target, path.join(dir, name), "file");
    await allRefuse(repo(dir), `${name} がリンクになっています`);
    expect(existsSync(target)).toBe(false);
  });

  test("親のフォルダがリンクなのは、今までどおり使える", async () => {
    const parent = tempDir();
    const link = path.join(tempDir(), "parent");
    linkDir(parent, link);
    const dir = path.join(link, "keys");
    await repo(dir).saveIdentity(own);
    await repo(dir).savePeer(host);
    expect(await repo(dir).load()).toEqual({ identity: own, peers: [host] });
  });
});

test("OS の失敗の文は、前置きと番号だけで、パスも鍵も名前もアドレスも入らない", async () => {
  const dir = remoteDir();
  await repo(dir).saveIdentity(own);
  await repo(dir).savePeer(joiner);
  const osError = (code: string, p: string) => Object.assign(new Error(`${code}: failed, '${p}'`), { code });
  const failing = (op: "writeFile" | "rename", code: string) =>
    repo(dir, {
      ...nodeFileOps,
      [op]: async (p: string) => {
        throw osError(code, p);
      },
    });
  const blocked = write({ "identity.json": identityJSON() });
  mkdirSync(path.join(blocked, "peers.json"));
  const fresh = remoteDir();
  const cases: [Promise<unknown>, string][] = [
    [repo(blocked).load(), `peers.json を読めません: ${readCode(path.join(blocked, "peers.json"))}`],
    [failing("writeFile", "ENOSPC").savePeer(host), "peers.json を書けません: ENOSPC"],
    [failing("rename", "EACCES").removePeer(fpB), "peers.json を置き換えられません: EACCES"],
    [
      repo(fresh, {
        ...nodeFileOps,
        writeFile: async (p) => {
          throw osError("EROFS", p);
        },
      }).saveIdentity(own),
      "identity.json を書けません: EROFS",
    ],
  ];
  for (const [op, message] of cases) {
    const err = await failure(op);
    expect((err as Error).message).toBe(message);
    for (const needle of [dir, blocked, fresh, own.key, "mac-pc", "192.0.2.10"]) {
      expect((err as Error).message).not.toContain(needle);
    }
  }
});

test("並べて呼んだ保存と削除は、呼んだ順に効く", async () => {
  const r = repo(remoteDir());
  const renamed: remote.KnownPeer = { ...host, name: "new-pc" };
  await Promise.all([
    r.saveIdentity(own),
    r.savePeer(host),
    r.savePeer(joiner),
    r.removePeer(fpA),
    r.savePeer(renamed),
  ]);
  expect((await r.load()).peers).toEqual([joiner, renamed]);
});

test("両方の役を持つ相手は、コードを出した側の行にアドレスを足して残す", async () => {
  const dir = remoteDir();
  const address = remote.newAddress("192.0.2.10");
  const both: remote.KnownPeer = { fingerprint: fpA, name: "windows-pc", issued: true, address, acceptsSend: false };
  await repo(dir).saveIdentity(own);
  await repo(dir).savePeer(both);
  expect(rows(dir)).toEqual([{ fingerprint: fpA, name: "windows-pc", side: "host", address }]);
  expect((await repo(dir).load()).peers).toEqual([both]);
});

test("送信の許可は、オンの行にだけ書き、無い行はオフで読む", async () => {
  const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(joinerRow) });
  expect((await repo(dir).load()).peers).toEqual([joiner]);
  const allowed = [remote.allowSend(joiner, true), remote.allowSend(host, true)];
  for (const p of allowed) await repo(dir).savePeer(p);
  expect(rows(dir)).toEqual([
    { ...joinerRow, acceptsSend: true },
    { fingerprint: fpA, name: "windows-pc", side: "host", acceptsSend: true },
  ]);
  expect((await repo(dir).load()).peers).toEqual(allowed);
  await repo(dir).savePeer(joiner);
  expect(rows(dir)[0]).toEqual(joinerRow);
});

test("送信の許可が false の行は、オフで読む", async () => {
  const dir = write({
    "identity.json": identityJSON(),
    "peers.json": peersJSON({ ...joinerRow, acceptsSend: false }),
  });
  expect((await repo(dir).load()).peers).toEqual([joiner]);
});

test("アドレスが読めないコードを出した側の行は、読まずに残す", async () => {
  const bad = { fingerprint: fpA, name: "windows-pc", side: "host", address: "http://x" };
  const dir = write({ "identity.json": identityJSON(), "peers.json": peersJSON(bad) });
  expect((await repo(dir).load()).peers).toEqual([]);
  await repo(dir).savePeer(joiner);
  expect(rows(dir)[0]).toEqual(bad);
});

test("番号 1 の peers.json を読んで書き戻しても、中身が同じ", async () => {
  const sample = readFileSync(path.join(import.meta.dir, "testdata", "compat", "remote", "peers.json"), "utf8");
  const dir = write({ "identity.json": identityJSON(), "peers.json": sample });
  const { peers } = await repo(dir).load();
  expect(peers).toHaveLength(2);
  for (const p of peers) await repo(dir).savePeer(p);
  expect(readFileSync(path.join(dir, "peers.json"), "utf8")).toBe(sample);
});

describe("鍵と相手を消す", () => {
  const good = { "identity.json": identityJSON(), "peers.json": peersJSON(toStored) };
  const cases: [string, Record<string, string>][] = [
    ["正常", good],
    ["鍵だけ", { "identity.json": identityJSON() }],
    ["相手だけ", { "peers.json": peersJSON(toStored) }],
    ["壊れた JSON", { "identity.json": "{", "peers.json": "{" }],
    ["知らない番号", { "identity.json": '{"version":2}', "peers.json": '{"version":2}' }],
    ["鍵と証明書の組違い", { ...good, "identity.json": identityJSON({ key: own.key, cert: other.cert }) }],
    ["書きかけが残っている", stored()],
  ];

  test.each(cases)("%s: 消えて、空を読み、新しい鍵を保存できる", async (_, files) => {
    const dir = write({ ...files, "lock.db": "" });
    const r = repo(dir);
    await r.clear();
    expect(readdirSync(dir)).toEqual(["lock.db"]);
    expect(await r.load()).toEqual({ identity: undefined, peers: [] });
    await r.saveIdentity(other);
    expect(await r.load()).toEqual({ identity: other, peers: [] });
  });

  test("何も無ければ何もせず、フォルダを作らない", async () => {
    const dir = remoteDir();
    await repo(dir).clear();
    expect(existsSync(dir)).toBe(false);
  });

  // ファイルの位置にフォルダを置くと、消せない
  test("peers.json を消せなければ identity.json を残し、文にパスと中身を入れない", async () => {
    const dir = write({ "identity.json": identityJSON() });
    mkdirSync(path.join(dir, "peers.json"));
    const err = await failure(repo(dir).clear());
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainError);
    const { message, cause } = err as Error;
    expect(message).toBe(`peers.json を消せません: ${String((cause as NodeJS.ErrnoException).code)}`);
    for (const needle of [dir, own.key]) expect(message).not.toContain(needle);
    expect(existsSync(path.join(dir, "identity.json"))).toBe(true);
  });

  test("identity.json.tmp を消せなければ、peers.json と identity.json を残す", async () => {
    const dir = write(good);
    mkdirSync(path.join(dir, "identity.json.tmp"));
    await expect(repo(dir).clear()).rejects.toThrow("identity.json.tmp を消せません");
    expect(readdirSync(dir).toSorted()).toEqual(["identity.json", "identity.json.tmp", "peers.json"]);
  });
});
