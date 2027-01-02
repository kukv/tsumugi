import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { settle } from "../app/apptest/settle";
import * as remotetest from "../app/remote/remotetest/fake";
import * as fspath from "../domain/fspath/fspath";
import * as remote from "../domain/remote/remote";
import { RemoteDirLock } from "../infra/filestore/remotelock";
import { RemotePeersRepository } from "../infra/filestore/remotepeers";
import { createIdentity } from "../infra/remotelink/certificate";
import { pcName } from "../infra/remotelink/host";
import { clientOptions, Tls } from "../infra/remotelink/link";
import type { RemoteView } from "../rpc/views";
import {
  boot,
  cannotListen,
  dirs,
  freePort,
  issue,
  join,
  memory,
  type Net,
  type PC,
  pcs,
  real,
  snapshot,
  supportDir,
} from "./remotehelpers.test";

// 2 台分を compose で組み立て、画面の要求だけで別の PC とつなぐ流れを確かめる。
// 偽の Transport と、本物の Tls(127.0.0.1)の両方で流す。

const off = {
  ok: false,
  error: { code: "conflict", message: "いまの状態ではできません: リモート接続がオフです" },
} as const;
const empty: RemoteView = {
  code: "",
  addresses: [],
  peers: [],
  request: null,
  waitingNumber: null,
  blocked: null,
  listenError: null,
  canRenewKey: false,
};

const cleanups: (() => void)[] = [];
let logs: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(async () => {
  for (const pc of pcs.splice(0)) {
    await pc.c.shutdown.run();
    await pc.c.refreshed;
  }
  for (const f of cleanups.splice(0)) f();
  for (const s of logs) s.mockRestore();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// 探す文字列。PEM は、ログでも JSON でも改行が 2 文字の \n になりうるので、本文の行ごとに探す。
// BEGIN と END の行と、短い行(偶然当たる)は除く。
function needles(secrets: readonly string[]): string[] {
  return secrets.flatMap((s) =>
    s.includes("\n") ? s.split(/\r?\n/).filter((line) => line.length >= 16 && !line.startsWith("-----")) : [s],
  );
}

// ログに、渡した値がどれも出ていない。
function expectNotLogged(secrets: readonly string[]): void {
  const logged = logs.flatMap((s) => s.mock.calls).map((call) => Bun.inspect(call));
  for (const line of logged) {
    for (const needle of needles(secrets)) expect(line).not.toContain(needle);
  }
}

function flows(open: () => Promise<Net>) {
  test("コードでつなぎ、許可すると両方が覚える。鍵の置き場所の外には書かず、合言葉とコードはどこにも書かない", async () => {
    const n = await open();
    const identities = [spyOn(n.a, "createIdentity"), spyOn(n.b, "createIdentity")];
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const beforeA = snapshot(a.dir);
    const beforeB = snapshot(b.dir);

    const offered = await issue(a);
    expect(offered.code).toStartWith("tsumugi-1-");
    expect(offered.peers).toEqual([]);
    const connecting = b.c.handlers.connectRemote({ address: n.address, code: offered.code });
    const asked = await a.until((v) => v.request !== null);
    const waiting = await b.until((v) => v.waitingNumber !== null);
    const name = pcName();
    // 許可するまで、どちらの一覧にも出ない
    expect([asked.peers, waiting.peers]).toEqual([[], []]);
    const { id, ...request } = asked.request!;
    expect(typeof id).toBe("string");
    expect(request).toEqual({ name, number: waiting.waitingNumber! });
    expect(await a.c.handlers.approveRemote({ id })).toEqual({ ok: true, value: undefined });
    expect(await connecting).toEqual({ ok: true, value: undefined });

    const code = remote.parseCode(offered.code);
    const keys = identities.flatMap((s) => s.mock.results).flatMap((r) => (r.type === "return" ? [r.value] : []));
    expect(keys).toHaveLength(2);
    const fingerprints = keys.map((k) => n.a.fingerprint(k));
    const addresses = [n.address, ...offered.addresses.map((x) => x.address)];
    const secrets = [code.secret, offered.code, ...fingerprints, ...keys.flatMap((k) => [k.key, k.cert]), ...addresses];

    // id は相手の証明書の指紋。keys は a、b の順
    const [fromA, fromB] = [await a.status(), await b.status()];
    // アドレスは、コードを入れた b の側にだけある
    expect([...fromB.peers, ...fromA.peers]).toEqual(
      fingerprints.map((id, i) => ({
        id,
        name,
        number: remote.confirmationNumber(id),
        address: i === 0 ? n.address : null,
        connected: true,
        problem: null,
        canListTasks: true,
        canReadTimeline: true,
        canSend: true,
        acceptsSend: false,
      })),
    );
    expect(asked.request?.number).toBe(remote.confirmationNumber(fingerprints[1]));
    expect([fromA.request, fromB.waitingNumber]).toEqual([null, null]);
    expect([fromA.peers.length, fromB.peers.length]).toEqual([1, 1]);
    expect([fromA.code, fromB.code]).toEqual(["", ""]);

    // remote.json の切り替え以外は、つなぐ前から何も増えも変わりもしない
    const unchanged = (pc: PC, before: ReturnType<typeof snapshot>, enabled: boolean) => {
      const after = snapshot(pc.dir);
      expect(after.directories).toEqual(before.directories);
      expect(after.directories).not.toContain("remote");
      expect(after.files.get("remote.json")).toBe(JSON.stringify({ enabled }));
      expect(new Map(after.files).set("remote.json", "")).toEqual(new Map(before.files).set("remote.json", ""));
      for (const [file, text] of after.files) {
        for (const needle of needles(secrets)) expect(text).not.toContain(needle);
        // 同梱のプラグインは PC の名前と同じ語を含みうる(中身が変わっていないことは上で確かめた)
        if (!file.startsWith("claude-plugin") && name !== "") expect(text).not.toContain(name);
      }
    };
    unchanged(a, beforeA, true);
    unchanged(b, beforeB, true);
    for (const pc of [a, b]) {
      // lock.db は、同じプロセスで開いて閉じると錠が外れうるので、大きさだけ見る
      expect(statSync(path.join(pc.keyDir, "lock.db")).size).toBe(0);
      const names = readdirSync(pc.keyDir).sort();
      expect(names).toEqual(["identity.json", "lock.db", "peers.json"]);
      for (const file of names.filter((n) => n !== "lock.db")) {
        const text = readFileSync(path.join(pc.keyDir, file), "utf8");
        for (const needle of [code.secret, offered.code]) expect(text).not.toContain(needle);
      }
    }

    expect(await a.c.handlers.setRemote({ on: false })).toEqual({ ok: true, value: undefined });
    expect(await a.status()).toEqual(empty);
    const left = await b.until((v) => v.peers[0]?.connected === false);
    expect(left).toEqual({
      ...empty,
      peers: [{ ...fromB.peers[0], connected: false, canListTasks: false, canReadTimeline: false, canSend: false }],
      canRenewKey: true,
    });
    unchanged(a, beforeA, false);
    unchanged(b, beforeB, true);
    expectNotLogged([...secrets, a.keyDir, b.keyDir, ...(name === "" ? [] : [name])]);
  });

  test.each(["出した側", "入れた側"] as const)(
    "%sを組み立て直すと、コードも許可もなしで自動で戻る",
    async (which) => {
      const n = await open();
      const a = await boot(supportDir(true), n.a);
      const b = await boot(supportDir(true), n.b);
      const offered = await issue(a);
      await join(a, b, n.address, offered.code);
      const [target, other, transport] = which === "出した側" ? [a, b, n.a] : [b, a, n.b];

      await target.c.shutdown.run();
      await other.until((v) => v.peers[0]?.connected === false);
      const reopened = await boot(target.dir, transport, false, target.keyDir);

      for (const pc of [reopened, other]) {
        const view = await pc.until((v) => v.peers[0]?.connected === true);
        expect([view.peers.length, view.request, view.waitingNumber, view.blocked]).toEqual([1, null, null, null]);
      }
      expect(reopened.shown).toEqual([]);
      expectNotLogged([offered.code, remote.parseCode(offered.code).secret, n.address, a.keyDir, b.keyDir]);
      // つなぎ直しの間隔は実際の時間で延びる
    },
    30_000,
  );

  test.each(["出した側", "入れた側"] as const)(
    "%sから取り消すと両方から消え、片方を組み立て直しても戻らない",
    async (which) => {
      const n = await open();
      const a = await boot(supportDir(true), n.a);
      const b = await boot(supportDir(true), n.b);
      await join(a, b, n.address, (await issue(a)).code);
      const [from, to, transport] = which === "出した側" ? [a, b, n.b] : [b, a, n.a];
      const id = (await from.status()).peers[0]?.id ?? "";

      expect(await from.c.handlers.revokeRemote({ id })).toEqual({ ok: true, value: undefined });

      for (const pc of [a, b]) await pc.until((v) => v.peers.length === 0);
      await to.c.shutdown.run();
      const reopened = await boot(to.dir, transport, false, to.keyDir);
      // コードの作成は、読み込みが終わるのを待つ
      await issue(reopened);
      for (const pc of [reopened, from]) {
        expect((await pc.status()).peers).toEqual([]);
        expect(JSON.parse(readFileSync(path.join(pc.keyDir, "peers.json"), "utf8"))).toEqual({ version: 1, peers: [] });
      }
      expectNotLogged([id, n.address, a.keyDir, b.keyDir]);
    },
    30_000,
  );

  test.each(["出した側", "入れた側"] as const)(
    "%sで鍵を作り直すと両方の一覧から消え、新しいコードと許可でつながり直せる",
    async (which) => {
      const n = await open();
      const identities = [spyOn(n.a, "createIdentity"), spyOn(n.b, "createIdentity")];
      const a = await boot(supportDir(true), n.a);
      const b = await boot(supportDir(true), n.b);
      await join(a, b, n.address, (await issue(a)).code);
      const [from, to] = which === "出した側" ? [a, b] : [b, a];
      // id は相手の証明書の指紋
      const old = (await to.status()).peers[0]?.id ?? "";
      expect((await from.status()).canRenewKey).toBe(true);

      expect(await from.c.handlers.renewRemoteKey(undefined)).toEqual({ ok: true, value: undefined });

      await to.until((v) => v.peers.length === 0);
      expect(await from.status()).toEqual(empty);
      expect(readdirSync(from.keyDir)).toEqual(["lock.db"]);

      await join(a, b, n.address, (await issue(a)).code);
      expect((await to.status()).peers[0]?.id).not.toBe(old);
      for (const pc of [a, b]) expect((await pc.status()).peers).toMatchObject([{ connected: true }]);
      const keys = identities.flatMap((s) => s.mock.results).flatMap((r) => (r.type === "return" ? [r.value] : []));
      expect(keys).toHaveLength(3);
      const name = pcName();
      expectNotLogged([
        ...keys.flatMap((k) => [k.key, k.cert, n.a.fingerprint(k)]),
        n.address,
        a.keyDir,
        b.keyDir,
        ...(name === "" ? [] : [name]),
      ]);
    },
    30_000,
  );

  test("覚えた記録が壊れていても、鍵を作り直すと使えるようになる", async () => {
    const n = await open();
    const keyDir = path.join(supportDir(), "keys");
    mkdirSync(keyDir);
    writeFileSync(path.join(keyDir, "peers.json"), "x");
    const a = await boot(supportDir(true), n.a, false, keyDir);
    const broken = await a.until((v) => v.blocked !== null);
    expect(broken.canRenewKey).toBe(true);

    expect(await a.c.handlers.renewRemoteKey(undefined)).toEqual({ ok: true, value: undefined });

    expect(await a.status()).toEqual(empty);
    expect(readdirSync(keyDir)).toEqual(["lock.db"]);
    const b = await boot(supportDir(true), n.b);
    await join(a, b, n.address, (await issue(a)).code);
    expect((await a.status()).peers).toMatchObject([{ connected: true }]);
    expectNotLogged([keyDir, b.keyDir, n.address]);
  }, 20_000);

  test("つながらないときも、コードと合言葉とアドレスをログに出さない", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    const code = remote.parseCode(offered.code);
    const other = remote.formatCode({ fingerprint: remote.newFingerprint("ab".repeat(32)), secret: code.secret });
    const connect = async (address: string, text: string) => {
      const got = await b.c.handlers.connectRemote({ address, code: text });
      return got.ok ? "ok" : got.error.code;
    };

    expect(await connect(n.address, other)).toBe("conflict");
    expect(await connect(`${n.address}:1`, offered.code)).toBe("validation");
    expect(await connect(n.address, `${offered.code}A`)).toBe("validation");
    // コードを出した側が止まると、届かない
    await a.c.shutdown.run();
    expect(await connect(n.address, offered.code)).toBe("conflict");

    expectNotLogged([code.secret, offered.code, other, n.address]);
    // Windows は、閉じたポートへの接続が断られるまで数秒かかる
  }, 20_000);

  test("届かないアドレスに直して切れても、正しく直せば、コードも許可もなしで戻る", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    await join(a, b, n.address, (await issue(a)).code);
    const id = (await b.status()).peers[0]?.id ?? "";
    // 予約された名前で、引けない
    const wrong = "tsumugi.invalid";
    const change = async (address: string) => {
      const got = await b.c.handlers.changeRemoteAddress({ id, address });
      return got.ok ? "ok" : got.error.code;
    };
    const url = `https://${n.address}/`;
    expect(await change(url)).toBe("validation");
    expect(await change(wrong)).toBe("ok");
    expect((await b.status()).peers).toMatchObject([{ address: wrong, connected: true }]);

    const dial = n.b.dial.bind(n.b);
    const dialedWrong = new Promise<void>((resolve) => {
      spyOn(n.b, "dial").mockImplementation((identity, to, signal) => {
        if (to === wrong) resolve();
        return dial(identity, to, signal);
      });
    });
    await a.c.handlers.setRemote({ on: false });
    await b.until((v) => v.peers[0]?.connected === false);
    await a.c.handlers.setRemote({ on: true });
    await dialedWrong;
    expect((await b.status()).peers).toMatchObject([{ address: wrong, connected: false }]);

    expect(await change(n.address)).toBe("ok");
    const view = await b.until((v) => v.peers[0]?.connected === true);
    expect([view.peers[0]?.address, view.request, view.waitingNumber]).toEqual([n.address, null, null]);
    expect(a.shown).toHaveLength(1);
    expectNotLogged([id, wrong, url, n.address, a.keyDir, b.keyDir]);
  }, 20_000);

  test("終了するとリモート接続が切れて相手は切断中になり、錠も外れる", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    await join(a, b, n.address, offered.code);
    expect((await a.status()).peers).toHaveLength(1);

    await a.c.shutdown.run();

    const left = await b.until((v) => v.peers[0]?.connected === false);
    expect(left.peers).toHaveLength(1);
    await b.c.shutdown.run();
    for (const pc of [a, b]) {
      const lock = new RemoteDirLock(fspath.newAbs(pc.keyDir));
      expect(await lock.acquire()).toBe(true);
      await lock.release();
    }
  });

  test("窓が前に無ければ名前の無い通知を 1 回出し、押すと窓を前に出すだけにする", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    await join(a, b, n.address, offered.code);

    expect(a.shown.map(({ title, body }) => ({ title, body }))).toEqual([
      { title: "別の PC が接続の許可を待っています", body: "" },
    ]);
    expect(b.shown).toEqual([]);
    const sent = a.sent.length;
    // 要求が消えたあとに押しても、窓が前に出るだけ
    a.click(a.shown[0]);
    expect(a.fronted()).toBe(1);
    expect(a.sent).toHaveLength(sent);
  });

  test("窓が前にあれば、通知を出さない", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a, true);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    await join(a, b, n.address, offered.code);
    expect(a.shown).toEqual([]);
  });

  test("断ると、入れた側に理由が返り、もう一度は許可できない", async () => {
    const n = await open();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    const connecting = b.c.handlers.connectRemote({ address: n.address, code: offered.code });
    const { request } = await a.until((v) => v.request !== null);
    const id = request?.id ?? "";

    expect(await a.c.handlers.rejectRemote({ id })).toEqual({ ok: true, value: undefined });

    expect(await connecting).toEqual({
      ok: false,
      error: {
        code: "conflict",
        message:
          "いまの状態ではできません: 相手の PC で許可されなかったか、通信が切れました。もう一度つなぐには、相手の PC で新しい接続コードを作成してください",
      },
    });
    expect(await a.c.handlers.approveRemote({ id })).toEqual({
      ok: false,
      error: { code: "conflict", message: "いまの状態ではできません: この要求はもうありません" },
    });
    expect((await a.status()).peers).toEqual([]);
    expectNotLogged([offered.code, remote.parseCode(offered.code).secret, n.address]);
  });

  for (const [what, text] of [
    ["オフに書き換わって", JSON.stringify({ enabled: false })],
    ["壊れて", "x"],
  ] as const) {
    test(`オンの間に remote.json が${what}も、settings は動いているかを返し、オフにすると止まる`, async () => {
      const n = await open();
      const a = await boot(supportDir(true), n.a);
      const b = await boot(supportDir(true), n.b);
      const offered = await issue(a);
      writeFileSync(path.join(a.dir, "remote.json"), text);
      const shown = async () => {
        const got = await a.c.handlers.settings(undefined);
        return got.ok ? got.value.remote : got.error.message;
      };

      expect(await shown()).toBe(true);
      expect(await a.c.handlers.setRemote({ on: false })).toEqual({ ok: true, value: undefined });

      expect(await shown()).toBe(false);
      const got = await b.c.handlers.connectRemote({ address: n.address, code: offered.code });
      expect(got.ok ? "ok" : got.error.code).toBe("conflict");
      // Windows は、閉じたポートへの接続が断られるまで数秒かかる
    }, 20_000);
  }

  // 初期値(remote.json が無い)と、オフで保存したあと
  for (const saved of [undefined, false]) {
    test(`オフ(保存: ${String(saved)})で起動すると、待ち受けも接続もせず、何も送らず、何も増えない`, async () => {
      const n = await open();
      const calls = [spyOn(n.a, "listen"), spyOn(n.a, "dial"), spyOn(n.a, "createIdentity")];
      const a = await boot(supportDir(saved), n.a);
      const before = snapshot(a.dir);
      const code = remote.formatCode({
        fingerprint: remote.newFingerprint("ab".repeat(32)),
        secret: "A".repeat(22),
      });

      expect(await a.c.handlers.issueRemoteCode(undefined)).toEqual(off);
      expect(await a.c.handlers.connectRemote({ address: n.address, code })).toEqual(off);
      expect(await a.status()).toEqual(empty);

      for (const spy of calls) expect(spy).not.toHaveBeenCalled();
      expect(a.changes()).toBe(0);
      expect(snapshot(a.dir)).toEqual(before);
      expect(before.files.has("remote.json")).toBe(saved !== undefined);
      expect(existsSync(a.keyDir)).toBe(false);
      expect(before.directories).not.toContain("remote");
    });
  }
}

describe("偽の Transport", () => {
  flows(memory);

  test("覚えた記録が壊れていたら、理由を出して断り、ログに手元のパスを出さない", async () => {
    const n = await memory();
    const keyDir = path.join(supportDir(), "keys");
    mkdirSync(keyDir);
    writeFileSync(path.join(keyDir, "peers.json"), "x");
    const a = await boot(supportDir(true), n.a, false, keyDir);

    const view = await a.until((v) => v.blocked !== null);

    expect(view.blocked).toBe(
      "この PC の鍵か、覚えた相手の記録を読めないので、リモート接続を使えません。ほかの機能は使えます",
    );
    expect(Bun.inspect(logs.flatMap((s) => s.mock.calls))).toContain("peers.json が壊れています");
    expectNotLogged([keyDir]);
  });

  test("終了は、相手の保存と錠の解放が終わるまで待つ", async () => {
    const n = await memory();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    const offered = await issue(a);
    const connecting = b.c.handlers.connectRemote({ address: n.address, code: offered.code });
    const { request } = await a.until((v) => v.request !== null);
    const gate = new remotetest.Gate();
    // 保存は、開くまで返らないものに差し替える
    const slow = spyOn(RemotePeersRepository.prototype, "savePeer").mockImplementation(() => gate.opened);
    cleanups.push(() => slow.mockRestore());
    const approving = a.c.handlers.approveRemote({ id: request?.id ?? "" });
    await settle();

    let finished = false;
    const run = a.c.shutdown.run().then(() => {
      finished = true;
    });
    // 同じ片づけをする b が終わるころには、待たない a も終わっている
    await b.c.shutdown.run();
    expect(finished).toBe(false);
    gate.open();
    await run;

    expect((await approving).ok).toBe(false);
    expect((await connecting).ok).toBe(false);
    expect(slow).toHaveBeenCalledTimes(1);
    const lock = new RemoteDirLock(fspath.newAbs(a.keyDir));
    expect(await lock.acquire()).toBe(true);
    await lock.release();
  });

  test("同じ鍵の置き場所の 2 つ目は使えず、1 つ目で取り消して終えたあとも、記録が戻らない", async () => {
    const n = await memory();
    const a = await boot(supportDir(true), n.a);
    const b = await boot(supportDir(true), n.b);
    await join(a, b, n.address, (await issue(a)).code);
    const second = await boot(supportDir(true), n.a, false, a.keyDir);
    await second.until((v) => v.blocked !== null);
    const id = (await a.status()).peers[0]?.id ?? "";

    expect(await a.c.handlers.revokeRemote({ id })).toEqual({ ok: true, value: undefined });
    await a.c.shutdown.run();

    // 錠の試し直しは、実際の時間で待つ
    const view = await second.until((v) => v.blocked === null);
    expect(view.peers).toEqual([]);
    await issue(second);
    expect([(await second.status()).peers, (await b.status()).peers]).toEqual([[], []]);
    expect(JSON.parse(readFileSync(path.join(a.keyDir, "peers.json"), "utf8"))).toEqual({ version: 1, peers: [] });
  }, 30_000);

  test("指紋の形でない id の取り消しは断る", async () => {
    const n = await memory();
    const a = await boot(supportDir(true), n.a);
    const got = await a.c.handlers.revokeRemote({ id: "x" });
    expect(got.ok ? "ok" : got.error.code).toBe("validation");
  });

  test("接続コードの合言葉は、出すたびに変わる", async () => {
    const n = await memory();
    const a = await boot(supportDir(true), n.a);
    const first = remote.parseCode((await issue(a)).code);
    const second = remote.parseCode((await issue(a)).code);
    expect(second.secret).not.toBe(first.secret);
  });
});

describe.skipIf(cannotListen)("本物の Tls", () => {
  flows(real);

  // つながるかを返す。
  function reach(port: number): Promise<string> {
    return new Promise((resolve) => {
      const s = net.connect({ port, host: "127.0.0.1" });
      s.once("connect", () => {
        s.destroy();
        resolve("connected");
      });
      s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
    });
  }

  test("オフにすると、ポートへの接続が断られる", async () => {
    const port = await freePort();
    const a = await boot(supportDir(true), new Tls({ port, host: "127.0.0.1" }));
    await issue(a);
    expect(await reach(port)).toBe("connected");

    await a.c.handlers.setRemote({ on: false });

    expect(await reach(port)).toBe("ECONNREFUSED");
    // Windows は、閉じたポートへの接続が断られるまで数秒かかる
  }, 20_000);

  test("黙ったまま pair を送らない相手は、時間が過ぎると切られる", async () => {
    const port = await freePort();
    const a = await boot(supportDir(true), new Tls({ port, host: "127.0.0.1", confirmMs: 2000 }));
    const offered = await issue(a);
    const started = performance.now();
    const socket = tls.connect({ ...clientOptions(createIdentity()), port, host: "127.0.0.1" });
    cleanups.push(() => socket.destroy());
    socket.on("error", () => {});
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    const connected = new Promise<void>((resolve) => socket.once("secureConnect", () => resolve()));
    // 読まないと、切られたことに気づけない
    socket.resume();
    await connected;

    await closed;

    // すぐには切らない(タイマーの誤差があるので、confirmMs より短く見る)
    expect(performance.now() - started).toBeGreaterThan(1000);
    // コードは有効なままで、相手は増えない
    expect(await a.status()).toEqual(offered);
  }, 20_000);
});
