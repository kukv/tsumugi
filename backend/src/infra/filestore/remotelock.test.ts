import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { abs } from "./helpers.test";
import { RemoteDirLock } from "./remotelock";

const temps: string[] = [];
const locks: RemoteDirLock[] = [];
const children: { kill(signal: "SIGKILL"): void; readonly exited: Promise<number> }[] = [];

// Windows は開いたままのファイルを消せないので、子を止め、錠を外してから消す
afterEach(async () => {
  for (const c of children.splice(0)) {
    c.kill("SIGKILL");
    await c.exited;
  }
  for (const l of locks.splice(0)) await l.release();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-filestore-"));
  temps.push(dir);
  return dir;
}

// まだ無い鍵の置き場所。
const keyDir = () => path.join(tempDir(), "keys");

function lockOf(dir: string): RemoteDirLock {
  const lock = new RemoteDirLock(abs(dir));
  locks.push(lock);
  return lock;
}

// 別のプロセスで本物の実装を読み込み、錠を取らせる。結果を出力してから、止められるまで持ち続ける。
async function child(dir: string) {
  const at = (file: string) => JSON.stringify(path.join(import.meta.dir, file));
  const script = `
    const { RemoteDirLock } = await import(${at("remotelock.ts")});
    const { newAbs } = await import(${at("../../domain/fspath/fspath.ts")});
    const lock = new RemoteDirLock(newAbs(${JSON.stringify(dir)}));
    console.log((await lock.acquire()) ? "locked" : "busy");
    // lock を参照し続ける(参照が消えると、GC で錠が外れる)。テストが止め損ねても残らないよう、時間で終える
    setTimeout(() => lock.release().then(() => process.exit()), 60_000);
  `;
  const p = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  children.push(p);
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`子プロセスが何も出さずに終わりました: ${out}`);
    out += new TextDecoder().decode(value);
  }
  return {
    result: out.trim(),
    kill: async () => {
      p.kill("SIGKILL");
      await p.exited;
    },
  };
}

test("別のプロセスが持つ間は取れず、持ち主を強制終了すると取れる", async () => {
  const dir = keyDir();
  const holder = await child(dir);
  expect(holder.result).toBe("locked");
  const lock = lockOf(dir);
  expect(await lock.acquire()).toBe(false);
  await holder.kill();
  // Windows では、OS が錠を外すのが少し遅れることがある
  const deadline = Date.now() + 5000;
  let taken = await lock.acquire();
  while (!taken && Date.now() < deadline) {
    await Bun.sleep(50);
    taken = await lock.acquire();
  }
  expect(taken).toBe(true);
}, 10_000);

test("持っている間、フォルダには lock.db だけがある", async () => {
  const dir = keyDir();
  expect(await lockOf(dir).acquire()).toBe(true);
  expect(readdirSync(dir)).toEqual(["lock.db"]);
});

test("外すと、別のプロセスが取れる。持っている間は取れない", async () => {
  const dir = keyDir();
  const lock = lockOf(dir);
  expect(await lock.acquire()).toBe(true);
  expect((await child(dir)).result).toBe("busy");
  await lock.release();
  expect((await child(dir)).result).toBe("locked");
});

test("同じプロセスの 2 つ目は取れず、1 つ目の錠も外れない", async () => {
  const dir = keyDir();
  const first = lockOf(dir);
  const second = lockOf(dir);
  expect(await first.acquire()).toBe(true);
  expect(await second.acquire()).toBe(false);
  await second.release();
  expect((await child(dir)).result).toBe("busy");
});

test("持っている間は、GC が走っても外れない", async () => {
  const dir = keyDir();
  const lock = lockOf(dir);
  expect(await lock.acquire()).toBe(true);
  Bun.gc(true);
  expect((await child(dir)).result).toBe("busy");
});

test("何度取っても true で、何度外してもよい。呼んだ順に効き、lock.db は消さない", async () => {
  const dir = keyDir();
  const lock = lockOf(dir);
  await lock.release();
  expect(existsSync(dir)).toBe(false);
  expect([await lock.acquire(), await lock.acquire()]).toEqual([true, true]);
  await lock.release();
  await lock.release();
  const got = lock.acquire();
  await Promise.all([got, lock.release()]);
  expect(await got).toBe(true);
  expect(existsSync(path.join(dir, "lock.db"))).toBe(true);
  expect((await child(dir)).result).toBe("locked");
});

// Windows では権限の指定が効かない
test.skipIf(process.platform === "win32")("フォルダは 0700、lock.db は 0600 にする", async () => {
  const mode = (p: string) => statSync(p).mode & 0o777;
  const fresh = keyDir();
  await lockOf(fresh).acquire();
  expect([mode(fresh), mode(path.join(fresh, "lock.db"))]).toEqual([0o700, 0o600]);

  const old = keyDir();
  mkdirSync(old);
  writeFileSync(path.join(old, "lock.db"), "");
  chmodSync(old, 0o755);
  chmodSync(path.join(old, "lock.db"), 0o644);
  await lockOf(old).acquire();
  expect([mode(old), mode(path.join(old, "lock.db"))]).toEqual([0o700, 0o600]);
});

test("フォルダがリンクなら断り、行き先に何も作らない", async () => {
  const real = tempDir();
  const link = keyDir();
  // Windows では junction(権限が要らない)
  symlinkSync(real, link, "junction");
  await expect(lockOf(link).acquire()).rejects.toThrow(new Error("鍵の置き場所がリンクになっています"));
  expect(readdirSync(real)).toEqual([]);
});

// ファイルのリンクを作れるかを、読み込むときに試す
function canLinkFile(): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-filestore-"));
  try {
    symlinkSync(path.join(dir, "none"), path.join(dir, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.skipIf(!canLinkFile()).each(["lock.db", "identity.json.tmp", "peers.json.tmp"])(
  "%s がリンクなら断り、行き先を変えない",
  async (name) => {
    const dir = keyDir();
    mkdirSync(dir);
    const target = path.join(path.dirname(dir), "target");
    writeFileSync(target, "x");
    symlinkSync(target, path.join(dir, name), "file");
    await expect(lockOf(dir).acquire()).rejects.toThrow(new Error(`${name} がリンクになっています`));
    expect(readFileSync(target, "utf8")).toBe("x");
  },
);

test("SQLite でない中身の lock.db は、パスの無い文で投げ、開いたものは閉じる", async () => {
  const dir = keyDir();
  mkdirSync(dir);
  const file = path.join(dir, "lock.db");
  const garbage = "これはデータベースではありません".repeat(100);
  writeFileSync(file, garbage);
  const lock = lockOf(dir);
  await expect(lock.acquire()).rejects.toThrow(new Error("lock.db を使えません: 26"));
  expect(readFileSync(file, "utf8")).toBe(garbage);
  // 閉じてあれば、Windows でも消せて、作り直せば取れる
  rmSync(file);
  expect(await lock.acquire()).toBe(true);
});

// 親の権限で mkdir を止められるか(Windows と root では止まらない)
test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "フォルダを作れなければ、パスの無い文で投げる",
  async () => {
    const dir = keyDir();
    const parent = path.dirname(dir);
    chmodSync(parent, 0o500);
    try {
      await expect(lockOf(dir).acquire()).rejects.toThrow(new Error("lock.db を使えません: EACCES"));
    } finally {
      chmodSync(parent, 0o700);
    }
  },
);
