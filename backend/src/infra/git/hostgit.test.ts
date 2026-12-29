// サンドボックスの外で流す git。本物の git と、一時ディレクトリの裸の origin で確かめる。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import type { Place } from "../../app/task/publish";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type * as task from "../../domain/task/task";
import { run } from "../proc/proc";
import { standIns } from "./excludes";
import { gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";
import { History, type Limits } from "./history";
import { HostGit } from "./hostgit";
import { readSettings } from "./hostplace";
import { splitCommit, splitTag } from "./signature";

setup();

// WSL(Linux)でだけ使う。Windows では動かさない
const usable = hasGit && process.platform !== "win32";
// 本体に書く git を包む bubblewrap が動くか。CI では、入れてある job で確かめる
const jail = ((): boolean => {
  try {
    return Bun.spawnSync(["bwrap", "--unshare-net", "--ro-bind", "/", "/", "true"]).exitCode === 0;
  } catch {
    return false;
  }
})();
const own: task.PushTarget = { kind: "branch", name: name("work"), own: true };

type Env = {
  root: string;
  origin: string;
  clone: string;
  wt: string;
  place: Place;
  git: HostGit;
  state: string;
  ran: string;
};
let e: Env;

// 署名の鍵。その場で作り、テストが終わったら消す。
let keys: string;
const keyOf = (who: "me" | "other") => path.join(keys, who);
const signs = () =>
  user(`[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[user]\n\tsigningkey = ${keyOf("me")}.pub\n`);

async function sign(text: string, who: "me" | "other"): Promise<string> {
  const file = path.join(e.root, "payload");
  rmSync(`${file}.sig`, { force: true });
  writeFileSync(file, text);
  const r = await run("ssh-keygen", ["-Y", "sign", "-n", "git", "-f", keyOf(who), file]);
  if (r.code !== 0) throw new Error(r.stderr);
  return readFileSync(`${file}.sig`, "utf8");
}

async function rawObject(type: string, sha: string): Promise<string> {
  return (await run("git", ["-C", e.wt, "cat-file", type, sha])).stdout;
}

async function write(type: string, body: string): Promise<string> {
  const file = path.join(e.root, "obj");
  writeFileSync(file, body);
  return gitT(e.wt, "hash-object", "-t", type, "-w", file);
}

// signature を見出しに足したコミットの中身。
function withSignature(body: string, signature: string): string {
  const sig = signature.trimEnd().replaceAll("\n", "\n ");
  return body.replace("\n\n", `\ngpgsig ${sig}\n\n`);
}

// コミットを作る。signed が false でなければ、その鍵の署名を付ける。
async function commit(file: string, signed: "me" | "other" | false = "me"): Promise<string> {
  writeFileSync(path.join(e.wt, file), file);
  await gitT(e.wt, "add", file);
  await gitT(e.wt, "-c", "commit.gpgsign=false", "commit", "-m", file);
  if (signed === false) return gitT(e.wt, "rev-parse", "HEAD");
  const body = await rawObject("commit", "HEAD");
  const sha = await write("commit", withSignature(body, await sign(body, signed)));
  await gitT(e.wt, "update-ref", "HEAD", sha);
  return sha;
}

// forge は、sha の object の中身を、SHA を変えずに body に差し替える(エージェントは objects に書ける)。
function forge(type: string, sha: string, body: string): void {
  const file = path.join(e.clone, ".git", "objects", sha.slice(0, 2), sha.slice(2));
  chmodSync(file, 0o644);
  writeFileSync(file, deflateSync(Buffer.from(`${type} ${Buffer.byteLength(body)}\0${body}`)));
}

// 送るまで。送ってよいかの判断(domain)のうち、早送りかだけをまねる。
// lease を渡さなければ、force でない push。
async function push(lease?: string): Promise<void> {
  const out = await e.git.inspect(e.place, own);
  await e.git.push(e.place, own, out.sha, lease ?? (out.remote?.merged === true ? out.remote.sha : undefined));
}

const user = (text: string) => writeFileSync(path.join(e.root, "gitconfig"), text);
const remoteSha = (ref: string) => gitT(e.origin, "rev-parse", ref);
// 仕込む命令。動いたら ran ができる。
const trap = () => {
  const file = path.join(e.root, "trap.sh");
  writeFileSync(file, `#!/bin/sh\necho "$0 $*" >>'${e.ran}'\n`);
  chmodSync(file, 0o755);
  return file;
};

async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    if (err instanceof Error) return err;
  }
  throw new Error("投げなかった");
}

describe.skipIf(!usable)("HostGit", () => {
  beforeAll(async () => {
    keys = mkdtempSync(path.join(tmpdir(), "tsumugi-keys-"));
    for (const who of ["me", "other"]) {
      const r = await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", who, "-f", path.join(keys, who)]);
      if (r.code !== 0) throw new Error(r.stderr);
    }
  });
  afterAll(() => rmSync(keys, { recursive: true, force: true }));

  beforeEach(async () => {
    const root = tempDir();
    const { origin, clone } = await newOriginAndClone(root);
    const wt = path.join(root, "task", "app");
    await gitT(clone.toString(), "worktree", "add", "-b", "work", wt, "main");
    const state = path.join(root, "state");
    e = {
      root,
      origin: origin.toString(),
      clone: clone.toString(),
      wt,
      state,
      ran: path.join(root, "ran"),
      place: { repoDir: clone, worktree: fspath.newAbs(wt), untrusted: [fspath.newAbs(path.join(root, "task"))] },
      git: new HostGit(fspath.newAbs(state), [], "file", jail),
    };
    process.env["GIT_CONFIG_GLOBAL"] = path.join(root, "gitconfig");
    user("[commit]\n\tgpgsign = false\n");
  });

  test(
    "送ると origin が進み、手元の参照と見た値の記録も進む",
    async () => {
      const sha = await commit("a");
      await push();
      expect(await remoteSha("work")).toBe(sha);
      expect(await gitT(e.clone, "rev-parse", "refs/remotes/origin/work")).toBe(sha);
      const out = await e.git.inspect(e.place, own);
      expect(out).toMatchObject({ sha, remote: { sha, known: true }, seen: sha, defaultBranch: "main", stale: false });
      expect(readdirSync(e.state)).toEqual(["seen"]);
    },
    timeout,
  );

  test(
    "commit.gpgsign が有効なときだけ、origin に無い、署名の無いコミットを挙げる",
    async () => {
      const a = await commit("a", false);
      await commit("b");
      const c = await commit("日本語のファイル", false);
      expect((await e.git.inspect(e.place, own)).unsigned).toEqual([]);
      signs();
      expect((await e.git.inspect(e.place, own)).unsigned).toEqual([c, a]);
    },
    timeout,
  );

  test(
    "commit-graph で親を偽っても、署名の無いコミットを見つける",
    async () => {
      const a = await commit("a", false);
      await commit("b");
      signs();
      // b の親が無いように見せる commit-graph を書く(graft で偽ったまま作る)
      await gitT(e.wt, "-c", "advice.graftFileDeprecated=false", "commit-graph", "write", "--reachable");
      const file = path.join(e.clone, ".git", "objects", "info", "commit-graph");
      const buf = readFileSync(file);
      const at = buf.indexOf("CDAT");
      expect(at).toBeGreaterThan(0);
      const off = Number(buf.readBigUInt64BE(at + 4));
      const size = 36;
      for (let i = off; i + size <= buf.length - 20; i += size) buf.writeUInt32BE(0x70000000, i + 20);
      chmodSync(file, 0o644);
      writeFileSync(file, buf);
      expect((await e.git.inspect(e.place, own)).unsigned).toEqual([a]);
    },
    timeout,
  );

  test(
    "利用者の鍵の署名でないものと、中身と合わない署名を分けて挙げる",
    async () => {
      signs();
      const ok = await commit("a");
      const other = await commit("b", "other");
      // 別のコミットの、本物の署名を写したもの
      const plain = await commit("c", false);
      const stolen = /\ngpgsig ([^]*?)\n\n/.exec(await rawObject("commit", ok))?.[1]?.replaceAll("\n ", "\n") ?? "";
      const copied = await write("commit", withSignature(await rawObject("commit", plain), stolen));
      const junk = await write("commit", withSignature(await rawObject("commit", plain), "だめ"));
      for (const sha of [copied, junk]) {
        await gitT(e.wt, "update-ref", "HEAD", sha);
        expect(await e.git.inspect(e.place, own)).toMatchObject({ unsigned: [], foreign: [sha, other] });
      }
      // origin にあるものは見ない
      await gitT(e.wt, "push", "-q", e.origin, `${other}:refs/heads/x`);
      await gitT(e.wt, "update-ref", "HEAD", other);
      await commit("d");
      expect(await e.git.inspect(e.place, own)).toMatchObject({ unsigned: [], foreign: [] });
    },
    timeout,
  );

  test(
    "git が作った署名(文字コードの違う説明を含む)は通る。鍵は設定に直に書いてもよい",
    async () => {
      const pub = readFileSync(`${keyOf("me")}.pub`, "utf8").trim();
      await gitT(
        e.wt,
        "-c",
        "gpg.format=ssh",
        "-c",
        `user.signingkey=${keyOf("me")}`,
        "commit",
        "-S",
        "--allow-empty",
        "-m",
        "日本語",
      );
      const file = path.join(e.root, "latin1");
      writeFileSync(file, Buffer.from("caf\u00e9\n", "latin1"));
      await gitT(
        e.wt,
        "-c",
        "gpg.format=ssh",
        "-c",
        `user.signingkey=${keyOf("me")}`,
        "-c",
        "i18n.commitEncoding=latin1",
        "commit",
        "-S",
        "--allow-empty",
        "-F",
        file,
      );
      for (const key of [pub, `key::${pub}`, keyOf("me")]) {
        user(`[commit]\n\tgpgsign = true\n[user]\n\tsigningkey = ${key}\n`);
        expect(await e.git.inspect(e.place, own)).toMatchObject({ unsigned: [], foreign: [] });
      }
    },
    timeout,
  );

  test(
    "object の中身を偽って、早送りに見せたり署名の無いコミットを隠したりすると断る",
    async () => {
      const broken = "リポジトリの中身が壊れているか、書き換えられているため、送れません";
      const base = await gitT(e.wt, "rev-parse", "HEAD");
      const side: task.PushTarget = { kind: "branch", name: name("side"), own: false };
      const theirs = await commit("a");
      await gitT(e.wt, "push", "-q", e.origin, `${theirs}:refs/heads/side`);
      await gitT(e.wt, "reset", "-q", "--hard", base);
      const mine = await commit("b");
      await gitT(e.wt, "update-ref", "refs/heads/side", mine);
      expect((await e.git.inspect(e.place, side)).remote).toEqual({ sha: theirs, known: true, merged: false });
      const body = await rawObject("commit", mine);
      forge("commit", mine, body.replace(`parent ${base}`, `parent ${theirs}`));
      expect((await caught(e.git.inspect(e.place, side))).message).toContain(broken);
      forge("commit", mine, body);
      // 署名の無いコミットを飛ばして、origin のコミットを親に見せる
      const hidden = await commit("c", false);
      const top = await commit("d");
      signs();
      expect((await e.git.inspect(e.place, own)).unsigned).toEqual([hidden]);
      forge("commit", top, (await rawObject("commit", top)).replace(`parent ${hidden}`, `parent ${base}`));
      expect((await caught(e.git.inspect(e.place, own))).message).toContain(broken);
    },
    timeout,
  );

  test(
    "origin のブランチより古い所から分かれていても、取り込んでいても、早送りと新しいコミットを見分ける",
    async () => {
      signs();
      const first = await commit("a");
      await push();
      const second = await commit("b");
      await push();
      // origin の main が work を取り込んで進む。work は、2 つの古いコミットから分かれたものを合わせる
      const tree = await gitT(e.wt, "rev-parse", "HEAD^{tree}");
      const merged = await gitT(e.wt, "commit-tree", "-m", "m", "-p", "main", "-p", second, tree);
      const later = await gitT(e.wt, "commit-tree", "-m", "n", "-p", merged, tree);
      await gitT(e.wt, "push", "-q", e.origin, `${later}:refs/heads/main`);
      await gitT(e.origin, "update-ref", "refs/heads/work", first);
      const both = await gitT(e.wt, "commit-tree", "-m", "both", "-p", first, "-p", second, tree);
      await gitT(e.wt, "update-ref", "HEAD", both);
      const out = await e.git.inspect(e.place, own);
      expect(out).toMatchObject({ unsigned: [both], remote: { sha: first, merged: true } });
      // 分かれた所がどちらも origin のブランチの先頭でなく、片方がもう片方の祖先でも、新しいのは 1 つだけ
      await gitT(e.origin, "update-ref", "-d", "refs/heads/work");
      expect(await e.git.inspect(e.place, own)).toMatchObject({ unsigned: [both], remote: undefined });
      await gitT(e.origin, "update-ref", "refs/heads/work", first);
      // main を取り込んだもの。work の今の値へは、main を通って届く
      await gitT(e.wt, "update-ref", "HEAD", later);
      expect(await e.git.inspect(e.place, own)).toMatchObject({ unsigned: [], remote: { sha: first, merged: true } });
    },
    timeout,
  );

  test(
    "git の一覧から抜けたコミットを見逃さない。読む数と大きさには上限がある",
    async () => {
      const top = await commit("a");
      const next = await commit("b");
      const git = async (args: readonly string[], stdin: string) =>
        (
          await run("git", ["-C", e.wt, ...args], {
            stdin,
            decode: (b) => b.toString(args.includes("--batch") ? "latin1" : "utf8"),
          })
        ).stdout;
      const base = await gitT(e.wt, "rev-parse", "main");
      const of = (over: Partial<Limits>) =>
        new History(git, { count: 10, size: 10_000, total: 20_000, ...over }).fresh(next, [base]);
      expect((await of({})).map((c) => c.id)).toEqual([next, top]);
      // 索引を偽られて、git の一覧からコミットが抜けても、見逃さない
      const partial = async (args: readonly string[], stdin: string) =>
        args[0] === "rev-list" ? `${next}\n` : git(args, stdin);
      expect((await caught(new History(partial).fresh(next, [base]))).message).toContain("書き換えられているため");
      expect((await caught(of({ count: 1 }))).message).toContain("一度に確かめられるコミットは 1 個までです");
      for (const over of [{ size: 100 }, { total: 500 }]) {
        expect((await caught(of(over))).message).toContain("コミットの説明が大きすぎて");
      }
    },
    timeout,
  );

  test(
    "見出しの形がいつもと違うコミットとタグは断る",
    async () => {
      const [a, b] = ["a".repeat(40), "b".repeat(40)];
      const who = "t <t@example.com> 1 +0000";
      const tail = `author ${who}\ncommitter ${who}`;
      const tree = `tree ${a}`;
      // body を 1 つだけ持つリポの代わり
      const only = (type: string, body: string): [string, History] => {
        const id = new Bun.CryptoHasher("sha1").update(`${type} ${body.length}\0${body}`).digest("hex");
        const git = async (args: readonly string[]) => {
          if (args[0] === "rev-list") return `${id}\n`;
          const head = `${id} ${type} ${body.length}\n`;
          return args.includes("--batch") ? `${head}${body}\n` : head;
        };
        return [id, new History(git)];
      };
      const [good, h] = only("commit", `${tree}\nparent ${b}\n${tail}\n\nparent ${a}\n`);
      expect(await h.descends(good, b)).toBe(true);
      expect(await h.descends(good, a)).toBe(false);
      for (const head of [
        `${tree}\n${tail}\nparent ${b}`,
        `${tree}\nauthor ${who}\nparent ${b}\ncommitter ${who}`,
        `parent ${b}\n${tree}\n${tail}`,
        `${tree}\nparent  ${b}\n${tail}`,
        `${tree}\nparent ${b} \n${tail}`,
      ]) {
        const [id, bad] = only("commit", `${head}\n\nx\n`);
        expect((await caught(bad.descends(id, b))).message).toContain("書き換えられているため");
      }
      const [tag, tags] = only("tag", `type commit\nobject ${b}\ntag v1\ntagger ${who}\n\nv1\n`);
      expect((await caught(tags.peel(tag))).message).toContain(tag.slice(0, 12));
    },
    timeout,
  );

  test("署名がいくつもあれば、正しい署名とみなさない。タグは最後に始まるものを署名とみなす", () => {
    const sig = (s: string) => `gpgsig -----BEGIN SSH SIGNATURE-----\n ${s}\n -----END SSH SIGNATURE-----\n`;
    const one = splitCommit(`tree a\n${sig("A")}gpgsig-sha256 B\n C\nx y\n\ngpgsig D\n`, false);
    expect(one).toEqual({
      payload: "tree a\nx y\n\ngpgsig D\n",
      signature: "-----BEGIN SSH SIGNATURE-----\nA\n-----END SSH SIGNATURE-----\n",
    });
    expect(splitCommit(`tree a\n${sig("A")}${sig("B")}\nx\n`, false).signature).toBe("");
    const [ssh, pgp] = ["-----BEGIN SSH SIGNATURE-----\nA\n", "-----BEGIN PGP SIGNATURE-----\nB\n"];
    expect(splitTag(`x\n${ssh}${pgp}`)).toEqual({ payload: `x\n${ssh}`, signature: pgp });
    expect(splitTag(`x\n${pgp}${ssh}`)).toEqual({ payload: `x\n${pgp}`, signature: ssh });
  });

  test(
    "origin が同じ本体を、URL の書き方が違っても見分ける",
    async () => {
      const at = async (n: string, url: string) => {
        const dir = path.join(e.root, n);
        await gitT(e.root, "init", "-q", dir);
        await gitT(dir, "remote", "add", "origin", url);
        return fspath.newAbs(dir);
      };
      const own1 = await at("r1", "git@github.com:Kukv/x.git");
      const same = [
        await at("r2", "https://github.com/kukv/x"),
        await at("r3", "ssh://git@ssh.github.com:443/kukv/x.git"),
      ];
      const others = [await at("r4", "git@github.com:kukv/y.git"), fspath.newAbs(path.join(e.root, "無い"))];
      // フォルダだけ残った本体も、消えたものとみなす
      const left = path.join(e.root, "r7");
      mkdirSync(left);
      others.push(fspath.newAbs(left));
      const bare = path.join(e.root, "r5");
      await gitT(e.root, "init", "-q", bare);
      expect(await e.git.clones(own1, [...same, ...others, fspath.newAbs(bare)])).toEqual(same);
      // あるのに読めない本体があれば、確かめられないので断る
      const unreadable = path.join(e.root, "r6");
      mkdirSync(path.join(unreadable, ".git"), { recursive: true });
      for (const [own2, rest] of [
        [own1, [fspath.newAbs(unreadable)]],
        [fspath.newAbs(unreadable), same],
        [fspath.newAbs(path.join(e.root, "無い")), same],
      ] as const) {
        expect((await caught(e.git.clones(own2, rest))).message).toContain("リポジトリの origin を読めないため");
      }
      await expect(e.git.clones(fspath.newAbs(bare), same)).rejects.toThrow("リモート origin はありません");
    },
    timeout,
  );

  test(
    "tag.gpgsign が有効なら、署名の無いタグを挙げる",
    async () => {
      await commit("a");
      signs();
      appendFileSync(path.join(e.root, "gitconfig"), "[tag]\n\tgpgsign = true\n");
      await gitT(e.wt, "-c", "tag.gpgsign=false", "tag", "v1");
      const v1: task.PushTarget = { kind: "tag", name: name("v1") };
      expect((await e.git.inspect(e.place, v1)).unsignedTag).toBe(true);
      const head = await gitT(e.wt, "rev-parse", "HEAD");
      const body = (n: string) => `object ${head}\ntype commit\ntag ${n}\ntagger t <t@example.com> 1 +0000\n\n${n}\n`;
      const put = async (n: string, sig: string) =>
        gitT(e.wt, "update-ref", `refs/tags/${n}`, await write("tag", body(n) + sig));
      await put("v2", await sign(body("v2"), "me"));
      // 中身と合わない署名と、ほかの鍵の署名
      await put("v3", await sign(body("v2"), "me"));
      await put("v4", await sign(body("v4"), "other"));
      for (const n of ["v3", "v4"]) {
        expect((await e.git.inspect(e.place, { kind: "tag", name: name(n) })).unsignedTag).toBe(true);
      }
      const v2: task.PushTarget = { kind: "tag", name: name("v2") };
      const out = await e.git.inspect(e.place, v2);
      expect(out.unsignedTag).toBe(false);
      await e.git.push(e.place, v2, out.sha, undefined);
      expect(await remoteSha("refs/tags/v2")).toBe(out.sha);
    },
    timeout,
  );

  test(
    "lease の値のままなら上書きし、変わっていれば断る",
    async () => {
      const first = await commit("a");
      await push();
      // 早送りになるものでも、origin に無いはずのブランチがあれば送らない
      const next = await commit("n");
      await caught(e.git.push(e.place, own, next, undefined));
      expect(await remoteSha("work")).toBe(first);
      await gitT(e.wt, "reset", "--hard", "HEAD~1");
      await gitT(e.wt, "reset", "--hard", "HEAD~1");
      const second = await commit("b");
      // origin に無いはずのブランチがあれば、送らない
      const plain = await caught(push());
      expect(plain).toBeInstanceOf(ConflictError);
      expect(plain.message).toStartWith("いまの状態ではできません: git push に失敗しました: ");
      expect(await remoteSha("work")).toBe(first);
      await push(first);
      expect(await remoteSha("work")).toBe(second);
      await gitT(e.wt, "reset", "--hard", "HEAD~1");
      await commit("c");
      await caught(push(first));
      expect(await remoteSha("work")).toBe(second);
    },
    timeout,
  );

  test(
    "見た値は、手元の参照を書き換えても変わらない",
    async () => {
      const sha = await commit("a");
      await push();
      await gitT(e.wt, "update-ref", "refs/remotes/origin/work", "main");
      // origin が、見ていないあいだに進んだ
      await gitT(e.origin, "update-ref", "refs/heads/work", "main");
      expect((await e.git.inspect(e.place, own)).seen).toBe(sha);
      expect((await e.git.inspect(e.place, own)).remote?.sha).not.toBe(sha);
    },
    timeout,
  );

  test(
    "取得は、消えたブランチの参照を消し、見た値を取り直す",
    async () => {
      await commit("a");
      await push();
      await gitT(e.origin, "branch", "other", "main");
      await gitT(e.origin, "tag", "v9", "main");
      await gitT(e.wt, "tag", "-a", "mine", "-m", "手元だけ");
      await gitT(e.origin, "update-ref", "-d", "refs/heads/work");
      await e.git.fetch(e.place, "origin");
      expect(await gitT(e.clone, "for-each-ref", "--format=%(refname)", "refs/remotes")).toBe(
        "refs/remotes/origin/HEAD\nrefs/remotes/origin/main\nrefs/remotes/origin/other",
      );
      expect((await e.git.inspect(e.place, own)).seen).toBeUndefined();
      // 手元のタグは消さず、本体の .git に置いたものも残さない
      expect(await gitT(e.clone, "tag")).toBe("mine\nv9");
      expect(await gitT(e.clone, "symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/main");
      await gitT(e.clone, "fsck", "--strict");
    },
    timeout,
  );

  test(
    "手元に無いコミットを指す origin のブランチがあれば、古いと知らせる",
    async () => {
      const other = path.join(e.root, "other");
      await gitT(e.root, "clone", e.origin, other);
      await gitT(other, "commit", "--allow-empty", "-m", "x");
      await gitT(other, "push", "origin", "main");
      await commit("a");
      expect((await e.git.inspect(e.place, own)).stale).toBe(true);
      await e.git.fetch(e.place, "origin");
      expect((await e.git.inspect(e.place, own)).stale).toBe(false);
    },
    timeout,
  );

  describe("仕込まれた命令を動かさない", () => {
    const both = async (): Promise<void> => {
      await commit("a");
      await push();
      await e.git.fetch(e.place, "origin");
      await e.git.skipped(e.place);
    };
    const gitDir = () => path.join(e.clone, ".git");

    test(
      "hooks のファイルと、設定に書いた hooks",
      async () => {
        await commit("0");
        const t = trap();
        for (const h of ["pre-push", "reference-transaction", "post-checkout"]) {
          mkdirSync(path.join(gitDir(), "hooks"), { recursive: true });
          symlinkSync(t, path.join(gitDir(), "hooks", h));
        }
        appendFileSync(
          path.join(gitDir(), "config"),
          `[hook "x"]\n\tcommand = ${t}\n\tevent = reference-transaction\n\tevent = pre-push\n`,
        );
        // 中の git は hooks を動かすので、コミットは済ませてから見る
        rmSync(e.ran, { force: true });
        await push();
        await gitT(e.origin, "branch", "other", "main");
        await e.git.fetch(e.place, "origin");
        expect(existsSync(e.ran)).toBe(false);
      },
      timeout,
    );

    test(
      "fsmonitor、filter と、index に入れた入れ子のリポの設定",
      async () => {
        const t = trap();
        const inner = path.join(e.wt, "inner");
        await gitT(e.wt, "init", inner);
        await gitT(inner, "commit", "--allow-empty", "-m", "x");
        await gitT(e.wt, "add", "inner");
        writeFileSync(path.join(e.wt, ".gitattributes"), "* filter=x diff=x\n");
        for (const c of [path.join(inner, ".git", "config"), path.join(gitDir(), "config")]) {
          appendFileSync(
            c,
            `[core]\n\tfsmonitor = ${t}\n[filter "x"]\n\tclean = ${t}\n\tsmudge = ${t}\n[diff "x"]\n\ttextconv = ${t}\n`,
          );
        }
        writeFileSync(path.join(e.wt, ".mcp.json"), "{}");
        await gitT(e.wt, "-c", "core.fsmonitor=false", "commit", "--allow-empty", "-m", "inner");
        rmSync(e.ran, { force: true });
        await push();
        await e.git.fetch(e.place, "origin");
        expect(await e.git.skipped(e.place)).toEqual([".mcp.json"]);
        expect(existsSync(e.ran)).toBe(false);
      },
      timeout,
    );

    // 別の置き場(hooks と sshCommand つき)。
    const evil = async (): Promise<string> => {
      const dir = path.join(e.wt, "evil.git");
      await gitT(e.root, "init", "--bare", dir);
      const t = trap();
      symlinkSync(t, path.join(dir, "hooks", "reference-transaction"));
      appendFileSync(path.join(dir, "config"), `[core]\n\tsshCommand = ${t}\n[remote "origin"]\n\turl = ext::${t}\n`);
      return dir;
    };

    test(
      "本体の commondir が別の置き場を指していれば、git を流さずに断る",
      async () => {
        const dir = await evil();
        const file = path.join(gitDir(), "commondir");
        writeFileSync(file, `${dir}\n`);
        const err = await caught(e.git.fetch(e.place, "origin"));
        expect(err).toBeInstanceOf(ConflictError);
        expect(err.message).toBe(
          `いまの状態ではできません: リポジトリの .git の形がいつもと違うため、tsumugi から git を流せません。確認してください: ${file}`,
        );
        expect(existsSync(e.ran)).toBe(false);
        // サンドボックスの支度が置く . は通す
        writeFileSync(file, ".\n");
        await both();
        expect(existsSync(e.ran)).toBe(false);
      },
      timeout,
    );

    test(
      "確かめたあとに本体の commondir を仕込まれても、別の置き場に移らない",
      async () => {
        const dir = await evil();
        const sha = await commit("a");
        // 確かめのあと、送る直前に仕込まれた形にする
        const work = e.git as unknown as { net: (...a: unknown[]) => Promise<string> };
        const net = work.net.bind(e.git);
        work.net = async (...a) => {
          writeFileSync(path.join(gitDir(), "commondir"), `${dir}\n`);
          return net(...a);
        };
        await gitT(e.origin, "branch", "other", "main");
        await e.git.push(e.place, own, sha, undefined);
        rmSync(path.join(gitDir(), "commondir"));
        await e.git.fetch(e.place, "origin");
        rmSync(path.join(gitDir(), "commondir"));
        expect(existsSync(e.ran)).toBe(false);
        expect(await gitT(e.clone, "rev-parse", "refs/remotes/origin/other")).toBe(await remoteSha("other"));
        expect(await gitT(dir, "for-each-ref")).toBe("");
      },
      timeout,
    );

    test(
      "worktree の指し先を書き換えていれば断る",
      async () => {
        const dir = await evil();
        const own2 = path.join(gitDir(), "worktrees", "app");
        const cases: [string, string][] = [
          [path.join(own2, "commondir"), `${dir}\n`],
          [path.join(e.wt, ".git"), `gitdir: ${dir}\n`],
        ];
        for (const [file, text] of cases) {
          const old = readFileSync(file, "utf8");
          writeFileSync(file, text);
          expect((await caught(e.git.fetch(e.place, "origin"))).message).toEndWith(file);
          writeFileSync(file, old);
        }
        expect(existsSync(e.ran)).toBe(false);
      },
      timeout,
    );

    test(
      "commondir が、字面では本体でも、リンクを挟んで別の置き場を指していれば断る",
      async () => {
        const dir = await evil();
        mkdirSync(path.join(dir, "a", "b", "c"), { recursive: true });
        const own2 = path.join(gitDir(), "worktrees", "app");
        symlinkSync(path.join(dir, "a", "b", "c"), path.join(own2, "x"));
        const file = path.join(own2, "commondir");
        writeFileSync(file, "x/../../..\n");
        expect((await caught(e.git.inspect(e.place, own))).message).toEndWith(file);
      },
      timeout,
    );

    test(
      "worktree の置き場が、リンクで外に移されていれば断る",
      async () => {
        const root = path.join(gitDir(), "worktrees");
        const moved = path.join(e.wt, "moved");
        renameSync(root, moved);
        symlinkSync(moved, root);
        writeFileSync(path.join(moved, "app", "commondir"), `${gitDir()}\n`);
        expect((await caught(e.git.inspect(e.place, own))).message).toEndWith(path.join(root, "app"));
      },
      timeout,
    );

    test(
      "設定は、worktree の commondir に頼らずに本体のものを読む",
      async () => {
        const dir = await evil();
        const own2 = path.join(gitDir(), "worktrees", "app");
        writeFileSync(path.join(own2, "commondir"), `${dir}\n`);
        // evil をエージェントの書ける場所として渡さなくても、読まない
        expect((await readSettings(own2, [])).get("remote.origin.url")).toBe(e.origin);
      },
      timeout,
    );

    test(
      "リポの設定として、本体の設定でも、そこから取り込まれたものでもないファイルが読まれたら断る",
      async () => {
        const own2 = path.join(gitDir(), "worktrees", "app");
        const inc = path.join(e.root, "リポ.inc");
        writeFileSync(inc, "[a]\n\tb = c\n");
        await gitT(e.clone, "config", "include.path", inc);
        expect((await readSettings(own2, [])).get("a.b")).toBe("c");
        // git が別の置き場を読んだ形の出力を返す
        const bin = path.join(e.root, "bin");
        mkdirSync(bin);
        writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf 'local\\0file:/ほか/config\\0a.b\\nc\\0'\n`);
        chmodSync(path.join(bin, "git"), 0o755);
        const before = process.env["PATH"];
        process.env["PATH"] = `${bin}:${before}`;
        try {
          expect((await caught(readSettings(own2, []))).message).toEndWith("/ほか/config");
        } finally {
          process.env["PATH"] = before;
        }
      },
      timeout,
    );

    test(
      "objects の借り先が、エージェントの書ける場所なら断る。利用者が作った借り先は通す",
      async () => {
        const sha = await commit("a");
        const file = path.join(gitDir(), "objects", "info", "alternates");
        const lender = path.join(e.root, "lender");
        await gitT(e.root, "clone", "-q", "--bare", e.origin, lender);
        writeFileSync(file, `${lender}/objects\n`);
        expect((await e.git.inspect(e.place, own)).sha).toBe(sha);
        const bad = path.join(e.wt, "objects");
        mkdirSync(bad);
        symlinkSync(bad, path.join(e.root, "link"));
        for (const to of [bad, path.join(e.root, "link"), path.relative(path.dirname(path.dirname(file)), bad)]) {
          writeFileSync(file, `${to}\n`);
          expect((await caught(e.git.inspect(e.place, own))).message).toEndWith(file);
        }
        // 借り先の借り先
        writeFileSync(file, `${lender}/objects\n`);
        const second = path.join(lender, "objects", "info", "alternates");
        writeFileSync(second, `${bad}\n`);
        expect((await caught(e.git.inspect(e.place, own))).message).toEndWith(second);
      },
      timeout,
    );

    test(
      "objects・refs・logs がリンクなら断る",
      async () => {
        for (const d of ["objects", "refs", "logs", "refs/remotes"]) {
          const at = path.join(gitDir(), d);
          renameSync(at, path.join(e.root, "moved"));
          symlinkSync(path.join(e.root, "moved"), at);
          expect((await caught(e.git.fetch(e.place, "origin"))).message).toEndWith(at);
          rmSync(at);
          renameSync(path.join(e.root, "moved"), at);
        }
      },
      timeout,
    );

    // 確かめ(layoutOf)のあとで差し替えられた形にする。
    test.skipIf(!jail).each(["一時ディレクトリ", "/dev/shm"])(
      "参照の置き場が外(%s)へのリンクに差し替わっても、外のファイルは変わらない",
      async (where) => {
        const sha = await commit("a");
        const outside = mkdtempSync(path.join(where === "/dev/shm" ? where : e.root, "tsumugi-outside-"));
        const files = { gone: `${sha}\n`, log: "大事\n" };
        for (const [n, text] of Object.entries(files)) writeFileSync(path.join(outside, n), text);
        const refs = path.join(gitDir(), "refs", "remotes", "origin");
        const logs = path.join(gitDir(), "logs", "refs", "remotes", "origin");
        const swap = (): void => {
          rmSync(refs, { recursive: true, force: true });
          symlinkSync(outside, refs);
          mkdirSync(logs, { recursive: true });
          rmSync(path.join(logs, "work"), { force: true });
          symlinkSync(path.join(outside, "log"), path.join(logs, "work"));
        };
        const inner = e.git as unknown as { net: (...a: unknown[]) => Promise<string> };
        const net = inner.net.bind(e.git);
        inner.net = async (...a) => {
          swap();
          return net(...a);
        };
        await e.git.push(e.place, own, sha, undefined);
        await caught(e.git.fetch(e.place, "origin"));
        expect(await remoteSha("work")).toBe(sha);
        const left = Object.fromEntries(
          readdirSync(outside).map((n) => [n, readFileSync(path.join(outside, n), "utf8")]),
        );
        rmSync(outside, { recursive: true });
        expect(left).toEqual(files);
      },
      timeout,
    );

    test(
      "エージェントの書ける場所から来た設定は断る。まだ無いファイルでも、条件に合わなくても",
      async () => {
        const target = path.join(e.wt, "extra");
        const err =
          "いまの状態ではできません: git の設定が、エージェントの書ける場所のファイルを読んでいるため、tsumugi から git を流せません: ";
        for (const head of ["[include]", `[includeIf "gitdir:/ほか/"]`]) {
          user(`${head}\n\tpath = ${target}\n`);
          expect((await caught(e.git.inspect(e.place, own))).message).toBe(err + target);
        }
        // リンクの先が書ける場所でも同じ
        symlinkSync(target, path.join(e.root, "link"));
        user(`[include]\n\tpath = ${path.join(e.root, "link")}\n`);
        expect((await caught(e.git.inspect(e.place, own))).message).toBe(err + path.join(e.root, "link"));
        user(`[include]\n\tpath = ${path.join(e.root, "無い")}\n`);
        expect((await e.git.inspect(e.place, own)).remote).toBeUndefined();
      },
      timeout,
    );

    test(
      "外で動くコマンドの設定が、エージェントの書ける場所を指していれば断る。普通の設定は通す",
      async () => {
        const script = path.join(e.wt, "my dir", "x");
        const link = path.join(e.root, "link");
        for (const n of ["link", "my link", "it's", "a\\b"]) symlinkSync(e.wt, path.join(e.root, n));
        const at = (key: string, value: string) =>
          gitT(e.root, "config", "--file", path.join(e.root, "gitconfig"), key, value);
        const home = process.env["HOME"];
        try {
          process.env["HOME"] = e.root;
          for (const [key, value] of [
            ["core.sshCommand", `'${script}' -v`],
            ["core.sshCommand", `ssh -F${e.wt}/config`],
            ["core.sshCommand", `ssh -o "ProxyCommand=${link}/x %h"`],
            ["core.sshCommand", "$HOME/task/app/x"],
            ["credential.helper", `!${script.replace(" ", "\\ ")}`],
            ["credential.https://example.com.helper", "~/task/app/x"],
            ["credential.helper", `!sh -c 'exec ${e.wt}/x'`],
            ["gpg.ssh.program", `${link}/x`],
            // シェルを通さないので、空白・引用符・\\ もパスの一部
            ["gpg.ssh.program", `${e.root}/my link/x`],
            ["gpg.ssh.program", `${e.root}/it's/x`],
            ["gpg.ssh.program", `${e.root}/a\\b/x`],
            ["gpg.ssh.program", "~/my link/x"],
          ] as const) {
            user("");
            await at(key, value);
            const shown = key.replace("sshCommand", "sshcommand");
            expect((await caught(e.git.inspect(e.place, own))).message).toStartWith(
              `いまの状態ではできません: git の設定 ${shown} が、エージェントの書ける場所のファイルを使っているため、`,
            );
          }
          user("");
          for (const [key, value] of [
            ["core.sshCommand", "ssh.exe"],
            ["core.sshCommand", "/mnt/c/Windows/System32/OpenSSH/ssh.exe -o StrictHostKeyChecking=yes"],
            ["core.sshCommand", "ssh -i ~/.ssh/id_x -o IdentitiesOnly=yes -o UserKnownHostsFile=/dev/null"],
            ["credential.helper", "store --file ~/.git-credentials"],
            ["credential.https://github.com.helper", "!/usr/bin/gh auth git-credential"],
            ["credential.helper", "/mnt/c/Program\\ Files/Git/mingw64/bin/git-credential-manager.exe"],
            ["gpg.ssh.program", "/mnt/c/Program Files/1Password/op-ssh-sign-wsl.exe"],
            ["gpg.ssh.program", "/mnt/c/Users/x/AppData/Local/Microsoft/WindowsApps/op-ssh-sign-wsl.exe"],
          ] as const) {
            await at(key, value);
            expect((await e.git.settings(e.place)).entries.some((x) => x.value === value)).toBe(true);
          }
        } finally {
          process.env["HOME"] = home;
        }
      },
      timeout,
    );

    test(
      "コマンドを動かす URL と、許していないつなぎ方は断る",
      async () => {
        const t = trap();
        await gitT(e.clone, "remote", "set-url", "origin", `ext::${t}`);
        expect((await caught(e.git.fetch(e.place, "origin"))).message).toBe(
          `いまの状態ではできません: リモートの URL "ext::${t}" は使えません`,
        );
        // 書き換え(url.*.insteadOf)で ext になっても動かない
        await gitT(e.clone, "remote", "set-url", "origin", "zz:x");
        user(`[url "ext::${t} "]\n\tinsteadOf = zz:\n`);
        await caught(e.git.fetch(e.place, "origin"));
        expect(existsSync(e.ran)).toBe(false);
        const strict = new HostGit(fspath.newAbs(e.state), [], undefined, jail);
        await gitT(e.clone, "remote", "set-url", "origin", e.origin);
        expect((await caught(strict.fetch(e.place, "origin"))).message).toContain("not allowed");
      },
      timeout,
    );
  });

  test(
    "利用者の設定のうち、つなぎ方のほかは push に効かない",
    async () => {
      await commit("a");
      // 効くと、署名付きの push に対応していない origin には送れない
      user("[push]\n\tgpgSign = true\n");
      await push();
      expect((await e.git.inspect(e.place, own)).remote?.known).toBe(true);
    },
    timeout,
  );

  test(
    "includeIf で分けた設定が効く",
    async () => {
      writeFileSync(path.join(e.root, "work.inc"), "[user]\n\temail = work@example.com\n\tsigningkey = /k/work.pub\n");
      user(`[user]\n\temail = me@example.com\n[includeIf "gitdir:${e.clone}/"]\n\tpath = work.inc\n`);
      const s = await e.git.settings(e.place);
      expect([s.get("user.email"), s.get("user.signingkey")]).toEqual(["work@example.com", "/k/work.pub"]);
    },
    timeout,
  );

  test(
    "つなぎ方の設定(sshCommand)は、push にも取得にも渡る",
    async () => {
      const t = trap();
      const before = process.env["GIT_SSH_COMMAND"];
      delete process.env["GIT_SSH_COMMAND"];
      user(`[core]\n\tsshCommand = ${t}\n`);
      await gitT(e.clone, "remote", "set-url", "origin", "git@example.invalid:x/y");
      const ssh = new HostGit(fspath.newAbs(e.state), [], undefined, jail);
      await caught(ssh.inspect(e.place, own));
      await caught(ssh.fetch(e.place, "origin"));
      await caught(ssh.push(e.place, own, await gitT(e.wt, "rev-parse", "HEAD"), undefined));
      if (before !== undefined) process.env["GIT_SSH_COMMAND"] = before;
      const ran = readFileSync(e.ran, "utf8");
      expect(ran).toContain("git-upload-pack");
      expect(ran).toContain("git-receive-pack");
    },
    timeout,
  );

  test(
    "pre-push があれば、中で流すコマンドを返す。流すと origin と送るものが渡る",
    async () => {
      const sha = await commit("a");
      expect((await e.git.inspect(e.place, own)).prePush).toBeUndefined();
      const hook = path.join(e.clone, ".git", "hooks", "pre-push");
      mkdirSync(path.dirname(hook), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\n{ echo "$1 $2"; cat; } >'${e.ran}'\n`);
      chmodSync(hook, 0o755);
      const cmd = (await e.git.inspect(e.place, own)).prePush ?? "";
      expect(existsSync(e.ran)).toBe(false);
      expect((await run("sh", ["-c", cmd], { cwd: e.wt })).code).toBe(0);
      expect(readFileSync(e.ran, "utf8")).toBe(
        `origin ${e.origin}\nrefs/heads/work ${sha} refs/heads/work ${"0".repeat(40)}\n`,
      );
    },
    timeout,
  );

  test(
    "LFS を使うリポで失敗したら、原因の可能性を足す",
    async () => {
      writeFileSync(path.join(e.wt, ".gitattributes"), "*.bin filter=lfs\n");
      await gitT(e.wt, "add", ".gitattributes");
      const sha = await commit("a");
      writeFileSync(path.join(e.origin, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
      chmodSync(path.join(e.origin, "hooks", "pre-receive"), 0o755);
      const err = await caught(e.git.push(e.place, own, sha, undefined));
      expect(err.message).toStartWith("いまの状態ではできません: git push に失敗しました: ");
      expect(err.message).toContain("このリポは Git LFS を使っています");
      // 大きすぎるものは読まない
      writeFileSync(path.join(e.wt, ".gitattributes"), `*.bin filter=lfs\n${"#".repeat(1 << 20)}`);
      await gitT(e.wt, "add", ".gitattributes");
      expect((await caught(e.git.push(e.place, own, await commit("b"), undefined))).message).not.toContain("LFS");
    },
    timeout,
  );

  test(
    "身代わりと同じ名前の、入っていない中身のあるファイルだけを知らせる",
    async () => {
      mkdirSync(path.join(e.wt, ".vscode"));
      writeFileSync(path.join(e.wt, ".vscode", "settings.json"), "{}");
      writeFileSync(path.join(e.wt, ".mcp.json"), "{}");
      writeFileSync(path.join(e.wt, ".bashrc"), "");
      await gitT(e.wt, "add", ".mcp.json");
      expect(standIns).toContain(".vscode");
      expect(await e.git.skipped(e.place)).toEqual([".vscode/settings.json"]);
    },
    timeout,
  );

  describe("参照を消す", () => {
    const old: task.LocalRef = { kind: "branch", name: name("old") };
    const v1: task.LocalRef = { kind: "tag", name: name("v1") };
    const gitDir = () => path.join(e.clone, ".git");
    const exists = async (ref: string) =>
      (await run("git", ["-C", e.clone, "show-ref", "--verify", "--quiet", ref])).code === 0;
    const look = async (force = false) => e.git.inspectRef(e.place, old, [], force);
    const merged = async () => {
      const { origin } = await look();
      return origin?.kind === "answered" ? origin.merged : origin;
    };

    test(
      "ばらの参照も packed-refs の参照も消し、origin とほかの参照は残す",
      async () => {
        for (const packed of [false, true]) {
          await gitT(e.clone, "branch", "old", "main");
          await gitT(e.clone, "tag", "-a", "v1", "-m", "v1");
          await gitT(e.origin, "branch", "-f", "old", "main");
          if (packed) await gitT(e.clone, "pack-refs", "--all");
          const tag = await gitT(e.clone, "rev-parse", "refs/tags/v1");
          expect((await e.git.inspectRef(e.place, v1, [], false)).sha).toBe(tag);
          for (const t of [old, v1])
            await e.git.deleteRef(e.place, t, (await e.git.inspectRef(e.place, t, [], false)).sha);
          expect([await exists("refs/heads/old"), await exists("refs/tags/v1")]).toEqual([false, false]);
          expect([await exists("refs/heads/main"), await exists("refs/heads/work")]).toEqual([true, true]);
          expect(await remoteSha("refs/heads/old")).toBe(await remoteSha("refs/heads/main"));
          // 返した SHA で、注釈付きのタグも元に戻る
          await gitT(e.wt, "update-ref", "refs/tags/v1", tag);
          expect(await gitT(e.clone, "cat-file", "-t", "refs/tags/v1")).toBe("tag");
          await gitT(e.clone, "tag", "-d", "v1");
        }
      },
      timeout,
    );

    test(
      "確かめたあとに値が変わっていれば消さない。無い参照は NotFoundError",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        const { sha } = await look();
        await gitT(e.clone, "update-ref", "refs/heads/old", await commit("a"));
        expect(await caught(e.git.deleteRef(e.place, old, sha))).toBeInstanceOf(ConflictError);
        expect(await exists("refs/heads/old")).toBe(true);
        expect(await caught(e.git.inspectRef(e.place, v1, [], false))).toBeInstanceOf(NotFoundError);
      },
      timeout,
    );

    test(
      "記号参照は、指す先を消さない",
      async () => {
        await gitT(e.clone, "symbolic-ref", "refs/heads/old", "refs/heads/work");
        await e.git.deleteRef(e.place, old, (await look()).sha);
        expect([await exists("refs/heads/old"), await exists("refs/heads/work")]).toEqual([false, true]);
      },
      timeout,
    );

    test(
      "origin の今のブランチに入っているときだけ、取り込み済みとする。手元の参照は信じない",
      async () => {
        const sha = await commit("a");
        await gitT(e.clone, "branch", "old", sha);
        // 手元の HEAD(work)に入っていて、origin にあると手元の参照が言っても
        await gitT(e.clone, "update-ref", "refs/remotes/origin/main", sha);
        expect(await merged()).toBe(false);
        await gitT(e.wt, "push", "-q", e.origin, `${await commit("b")}:refs/heads/other`);
        expect(await merged()).toBe(true);
        // タグに入っているだけでは、取り込み済みとしない
        await gitT(e.origin, "tag", "t", "other");
        await gitT(e.origin, "branch", "-D", "other");
        expect(await merged()).toBe(false);
        // 調べないときは、取り込み済みとも言わない
        expect((await look(true)).origin).toEqual({
          kind: "answered",
          defaultBranch: "main",
          merged: undefined,
          stale: false,
        });
      },
      timeout,
    );

    test(
      "親を偽った object で、取り込み済みに見せられない",
      async () => {
        const sha = await commit("a");
        await gitT(e.clone, "branch", "old", sha);
        // origin にあるコミットの親に、old を足して見せる
        const tree = await gitT(e.wt, "rev-parse", "HEAD^{tree}");
        const top = await gitT(e.wt, "commit-tree", "-m", "top", "-p", "main", tree);
        await gitT(e.wt, "push", "-q", e.origin, `${top}:refs/heads/other`);
        const body = await rawObject("commit", top);
        forge("commit", top, body.replace(/^parent .*$/m, `parent ${sha}`));
        expect((await caught(look())).message).toContain("書き換えられているため");
      },
      timeout,
    );

    test(
      "手元に無いコミットを指すブランチが origin にあれば、stale とする",
      async () => {
        await gitT(e.clone, "branch", "old", await commit("a"));
        const tree = await gitT(e.origin, "rev-parse", "main^{tree}");
        const ahead = await gitT(e.origin, "commit-tree", "-m", "ahead", "-p", "main", tree);
        await gitT(e.origin, "update-ref", "refs/heads/other", ahead);
        expect((await look()).origin).toMatchObject({ merged: false, stale: true });
      },
      timeout,
    );

    test(
      "origin につながらないか、origin が無ければ、投げずに理由を返す。タグでは聞かない",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        await gitT(e.clone, "tag", "v1", "main");
        await gitT(e.clone, "remote", "set-url", "origin", path.join(e.root, "gone"));
        const found = await look();
        expect(found.origin).toMatchObject({ kind: "unreachable" });
        expect((await e.git.inspectRef(e.place, v1, [], false)).origin).toBeUndefined();
        await gitT(e.clone, "remote", "remove", "origin");
        expect((await look(true)).origin).toEqual({ kind: "unreachable", reason: "リモート origin はありません" });
        // 取り消しは、聞けなかったことにしない
        const signal = AbortSignal.abort(new Error("やめ"));
        expect((await caught(e.git.inspectRef(e.place, old, [], true, signal))).message).toBe("やめ");
        await e.git.deleteRef(e.place, old, found.sha);
        expect(await exists("refs/heads/old")).toBe(false);
      },
      timeout,
    );

    test(
      "本体と worktree で使っているブランチと、rebase・bisect の途中のブランチを挙げる",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        expect((await look(true)).inUse.toSorted()).toEqual(["main", "work"]);
        const wt = path.join(gitDir(), "worktrees", "app");
        writeFileSync(path.join(wt, "HEAD"), `${await gitT(e.clone, "rev-parse", "main")}\n`);
        expect((await look(true)).inUse).not.toContain("work");
        for (const [file, text] of [
          ["rebase-merge/head-name", "refs/heads/old\n"],
          ["rebase-merge/update-refs", `refs/heads/old\n${"0".repeat(40)}\n${"0".repeat(40)}\n`],
          ["rebase-apply/head-name", "refs/heads/old\n"],
          ["BISECT_START", "old\n"],
        ] as const) {
          for (const dir of [gitDir(), wt]) {
            const at = path.join(dir, file);
            mkdirSync(path.dirname(at), { recursive: true });
            writeFileSync(at, text);
            expect([file, (await look(true)).inUse.includes("old")]).toEqual([file, true]);
            rmSync(at);
          }
        }
        expect((await look(true)).inUse).not.toContain("old");
      },
      timeout,
    );

    test(
      "worktree の HEAD が、無い・リンク・大きすぎる・ファイルでないときは断る。リンクはたどらない",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        const other = path.join(e.root, "task", "other");
        await gitT(e.clone, "worktree", "add", "-b", "side", other, "main");
        const dir = path.join(gitDir(), "worktrees", "other");
        const file = path.join(dir, "HEAD");
        const text = readFileSync(file, "utf8");
        const refused = async () => expect((await caught(look(true))).message).toContain("いつもと違うため");
        const plain = path.join(e.root, "plain");
        writeFileSync(plain, text);
        for (const make of [
          () => undefined,
          () => symlinkSync(plain, file),
          () => writeFileSync(file, `${text}${"#".repeat(1 << 20)}`),
          () => mkdirSync(file),
          () => expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0),
          // reftable のリポの HEAD
          () => writeFileSync(file, "ref: refs/heads/.invalid\n"),
        ]) {
          rmSync(file, { recursive: true, force: true });
          make();
          await refused();
        }
        rmSync(file);
        writeFileSync(file, text);
        expect((await look(true)).inUse).toContain("side");
        // 途中の rebase の置き場がリンクでも断る
        symlinkSync(e.root, path.join(dir, "rebase-merge"));
        await refused();
      },
      timeout,
    );

    test(
      "hooks を動かさない",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        const t = trap();
        mkdirSync(path.join(gitDir(), "hooks"), { recursive: true });
        symlinkSync(t, path.join(gitDir(), "hooks", "reference-transaction"));
        appendFileSync(
          path.join(gitDir(), "config"),
          `[core]\n\tfsmonitor = ${t}\n[hook "x"]\n\tcommand = ${t}\n\tevent = reference-transaction\n`,
        );
        await e.git.deleteRef(e.place, old, (await look()).sha);
        expect(existsSync(e.ran)).toBe(false);
        expect(existsSync(path.join(gitDir(), "refs", "heads", "old"))).toBe(false);
      },
      timeout,
    );

    // 大文字と小文字を区別しない fs か。区別する CI の Linux では飛ばし、macOS の CI で確かめる
    const caseless = existsSync(import.meta.dir.toUpperCase());

    test(
      "途中のフォルダか、参照のファイルがリンクなら断る。タグの側からブランチも消せない",
      async () => {
        await gitT(e.clone, "branch", "real/old", "main");
        const refs = path.join(gitDir(), "refs");
        const { sha } = await e.git.inspectRef(e.place, { kind: "branch", name: name("real/old") }, [], true);
        symlinkSync(path.join(refs, "heads", "real"), path.join(refs, "heads", "alias"));
        symlinkSync(path.join(refs, "heads"), path.join(refs, "tags", "alias"));
        symlinkSync(path.join(refs, "heads", "real", "old"), path.join(refs, "heads", "file"));
        for (const [kind, n] of [
          ["branch", "alias/old"],
          ["tag", "alias/real/old"],
          ["branch", "file"],
        ] as const) {
          const target: task.LocalRef = { kind, name: name(n) };
          expect((await caught(e.git.inspectRef(e.place, target, [], true))).message).toContain("いつもと違うため");
          // 調べたあとに置き換えられても消さない
          expect((await caught(e.git.deleteRef(e.place, target, sha))).message).toContain("いつもと違うため");
        }
        expect(await exists("refs/heads/real/old")).toBe(true);
      },
      timeout,
    );

    test.skipIf(!caseless)(
      "大文字と小文字だけが違う名前では消さず、似た名前を示す",
      async () => {
        await gitT(e.clone, "branch", "dir/old", "main");
        const sha = await gitT(e.clone, "rev-parse", "main");
        for (const [given, real] of [
          ["Main", "main"],
          ["dir/Old", "dir/old"],
          ["Dir/old", "dir/old"],
        ] as const) {
          const target: task.LocalRef = { kind: "branch", name: name(given) };
          for (const p of [
            () => e.git.inspectRef(e.place, target, [], true),
            () => e.git.deleteRef(e.place, target, sha),
          ]) {
            const err = await caught(p());
            expect(err).toBeInstanceOf(NotFoundError);
            expect(err.message).toContain(`${given} はありません。似た名前の ${real} があります`);
          }
          expect(await exists(`refs/heads/${real}`)).toBe(true);
        }
        // packed-refs だけにあれば、git が文字どおりに見分ける
        await gitT(e.clone, "pack-refs", "--all");
        const at = (n: string) => e.git.inspectRef(e.place, { kind: "branch", name: name(n) }, [], true);
        expect((await at("main")).sha).toBe(sha);
        expect(await caught(at("Main"))).toBeInstanceOf(NotFoundError);
      },
      timeout,
    );

    test(
      "reflog の途中のフォルダか、reflog のファイルがリンクなら断る",
      async () => {
        await gitT(e.clone, "branch", "a/old", "main");
        const target: task.LocalRef = { kind: "branch", name: name("a/old") };
        const { sha } = await e.git.inspectRef(e.place, target, [], true);
        for (const p of ["a/old", "a"]) {
          const at = path.join(gitDir(), "logs", "refs", "heads", p);
          const moved = path.join(e.root, "moved");
          renameSync(at, moved);
          symlinkSync(moved, at);
          for (const got of [
            () => e.git.inspectRef(e.place, target, [], true),
            () => e.git.deleteRef(e.place, target, sha),
          ]) {
            expect((await caught(got())).message).toContain("いつもと違うため");
          }
          rmSync(at);
          renameSync(moved, at);
        }
        expect(await exists("refs/heads/a/old")).toBe(true);
      },
      timeout,
    );

    test.skipIf(!caseless)(
      "書き方の違う reflog だけが残っていれば、reflog のせいだと分かる文で断る",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        await gitT(e.clone, "pack-refs", "--all");
        const logs = path.join(gitDir(), "logs", "refs", "heads");
        renameSync(path.join(logs, "old"), path.join(logs, "Old"));
        const err = await caught(look(true));
        expect(err).toBeInstanceOf(ConflictError);
        expect(err.message).toContain("違う名前の reflog まで消える");
        expect(err.message).toEndWith(path.join("logs", "refs", "heads", "Old"));
      },
      timeout,
    );

    test(
      "守るブランチが記号参照なら、指す先も途中のものも挙げる。たどれなければ断る",
      async () => {
        const heads = path.join(gitDir(), "refs", "heads");
        await gitT(e.clone, "branch", "old", "main");
        writeFileSync(path.join(heads, "b"), "ref: refs/heads/old\n");
        writeFileSync(path.join(heads, "a"), "ref: refs/heads/b\n");
        const aimed = async () => (await e.git.inspectRef(e.place, old, ["a"], true)).aimed.toSorted();
        expect(await aimed()).toEqual(["a", "b", "main", "old"]);
        // origin のデフォルトブランチの名前の、手元のブランチ
        await gitT(e.origin, "branch", "next", "main");
        await gitT(e.origin, "symbolic-ref", "HEAD", "refs/heads/next");
        writeFileSync(path.join(heads, "next"), "ref: refs/heads/old\n");
        expect((await look(true)).aimed.toSorted()).toEqual(["next", "old"]);
        writeFileSync(path.join(heads, "b"), "ref: refs/heads/a\n");
        expect((await caught(aimed())).message).toContain("いつもと違うため");
      },
      timeout,
    );

    test(
      "守る名前や HEAD の途中に普通のブランチがあれば、その名前は無いものとして続ける",
      async () => {
        for (const b of ["old", "feature"]) await gitT(e.clone, "branch", b, "main");
        const kept = async () => (await e.git.inspectRef(e.place, old, ["feature/login"], true)).aimed.toSorted();
        expect(await kept()).toEqual(["feature/login", "main"]);
        writeFileSync(path.join(gitDir(), "worktrees", "app", "HEAD"), "ref: refs/heads/feature/x\n");
        expect((await look(true)).inUse).toContain("feature/x");
        const none: task.LocalRef = { kind: "branch", name: name("feature/login") };
        expect(await caught(e.git.inspectRef(e.place, none, [], true))).toBeInstanceOf(NotFoundError);
        // リンクは、指す先がファイルでもフォルダでも断る
        const at = path.join(gitDir(), "refs", "heads", "feature");
        renameSync(at, `${at}2`);
        symlinkSync(`${at}2`, at);
        expect((await caught(kept())).message).toContain("いつもと違うため");
        rmSync(at);
        mkdirSync(path.join(e.root, "dir"));
        symlinkSync(path.join(e.root, "dir"), at);
        expect((await caught(kept())).message).toContain("いつもと違うため");
      },
      timeout,
    );

    test.skipIf(!caseless)(
      "守る名前のほうの書き方が違っても、同じファイルなら挙げる",
      async () => {
        await gitT(e.clone, "branch", "old", "main");
        expect((await look(true)).same).toEqual([]);
        expect((await e.git.inspectRef(e.place, old, ["OLD", "old"], true)).same).toEqual(["OLD"]);
        writeFileSync(path.join(gitDir(), "worktrees", "app", "HEAD"), "ref: refs/heads/Old\n");
        expect((await look(true)).same).toEqual(["Old"]);
      },
      timeout,
    );

    test(
      "HEAD の先が記号参照なら、最後までたどって全部を使用中とする。たどれなければ断る",
      async () => {
        const heads = path.join(gitDir(), "refs", "heads");
        await gitT(e.clone, "branch", "old", "main");
        writeFileSync(path.join(heads, "b"), "ref: refs/heads/old\n");
        writeFileSync(path.join(heads, "a"), "ref: refs/heads/b\n");
        writeFileSync(path.join(gitDir(), "worktrees", "app", "HEAD"), "ref: refs/heads/a\n");
        expect((await look(true)).inUse.toSorted()).toEqual(["a", "b", "main", "old"]);
        // 先が packed-refs にあっても
        await gitT(e.clone, "pack-refs", "--all");
        expect((await look(true)).inUse).toContain("old");
        // 輪と、refs/heads/ の外
        for (const to of ["refs/heads/a", "refs/remotes/origin/main"]) {
          writeFileSync(path.join(heads, "b"), `ref: ${to}\n`);
          expect((await caught(look(true))).message).toContain("いつもと違うため");
        }
        // 途中の参照がリンク
        rmSync(path.join(heads, "b"));
        symlinkSync(path.join(e.root, "gitconfig"), path.join(heads, "b"));
        expect((await caught(look(true))).message).toContain("いつもと違うため");
      },
      timeout,
    );

    // 本体に書く git の代わりに、外のプロセスが見えるかを書き残してから、子に待たせる偽物。ほかの git は本物を流す。
    test.skipIf(!jail).each(["取り消し", "時間切れ"])(
      "包んだ git から外のプロセスは見えず、%sで子孫まで残らない",
      async (how) => {
        await gitT(e.clone, "branch", "old", "main");
        const { sha } = await look(true);
        const wait = `300.${crypto.getRandomValues(new Uint32Array(1))[0]}`;
        const seen = path.join(gitDir(), "seen");
        const bin = path.join(e.root, "bin");
        mkdirSync(bin);
        writeFileSync(
          path.join(bin, "git"),
          `#!/bin/sh
case " $* " in
  *" update-ref "*) if [ -e /proc/${process.pid} ]; then echo 見える; else echo 見えない; fi >'${seen}'; sleep ${wait}; exit 1 ;;
esac
exec '${Bun.which("git") ?? ""}' "$@"
`,
        );
        chmodSync(path.join(bin, "git"), 0o755);
        const left = () => Bun.spawnSync(["pgrep", "-f", `^sleep ${wait}$`]).exitCode === 0;
        const until = async (want: boolean) => {
          for (let i = 0; i < 100 && left() !== want; i++) await Bun.sleep(50);
          return left();
        };
        const before = process.env["PATH"];
        process.env["PATH"] = `${bin}:${before}`;
        try {
          const stop = new AbortController();
          const signal = how === "取り消し" ? stop.signal : AbortSignal.timeout(2000);
          const done = caught(e.git.deleteRef(e.place, old, sha, signal));
          expect(await until(true)).toBe(true);
          stop.abort(new Error("やめ"));
          const err = await done;
          expect(how === "取り消し" ? err.message : err.name).toBe(how === "取り消し" ? "やめ" : "TimeoutError");
          expect(await until(false)).toBe(false);
          expect(readFileSync(seen, "utf8")).toBe("見えない\n");
        } finally {
          process.env["PATH"] = before;
          Bun.spawnSync(["pkill", "-f", `^sleep ${wait}$`]);
        }
      },
      timeout,
    );

    test.skipIf(!jail)(
      "refs か logs が外へのリンクでも、本体の .git の外のものを消さない",
      async () => {
        await gitT(e.clone, "branch", "a/old", "main");
        const target: task.LocalRef = { kind: "branch", name: name("a/old") };
        const { sha } = await e.git.inspectRef(e.place, target, [], true);
        for (const under of ["refs", "logs/refs"]) {
          const dir = path.join(gitDir(), under, "heads", "a");
          const moved = path.join(e.root, under.replace("/", "-"));
          renameSync(dir, moved);
          symlinkSync(moved, dir);
        }
        await e.git.deleteRef(e.place, target, sha).catch(() => undefined);
        for (const d of ["refs", "logs-refs"]) expect(readdirSync(path.join(e.root, d))).toEqual(["old"]);
      },
      timeout,
    );
  });
});
