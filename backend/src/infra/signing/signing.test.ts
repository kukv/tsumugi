// 署名の取り次ぎ。本物の git と sh、偽の署名のプログラムで確かめる(鍵は作らない)。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import { Settings } from "../git/hostplace";
import { run, type RunResult } from "../proc/proc";
import { relayScript } from "./relay";
import { Signing, type SettingsOf } from "./signing";

const usable = process.platform !== "win32" && Bun.which("git") !== null;
const timeout = 60_000;

let root: string;
let log: string;
let signing: Signing;
let env: Record<string, string>;
let requests: string;
let repo: string;

// 偽の署名のプログラム。引数と、署名の対象の先頭を残す。mode のファイルで、断る・返事をしないを選ぶ。
function signer(): string {
  const file = path.join(root, "signer");
  writeFileSync(
    file,
    `#!/bin/sh
for f; do :; done
echo "$*" >>'${log}'
case "$(cat '${root}/mode' 2>/dev/null)" in
deny) echo "承認されませんでした" >&2; exit 1 ;;
hang) exec sleep 60 ;;
esac
{ echo "-----BEGIN SSH SIGNATURE-----"; cksum <"$f" | tr -d ' '; echo "-----END SSH SIGNATURE-----"; } >"$f.sig"
`,
  );
  chmodSync(file, 0o755);
  return file;
}

const settings = (over: Record<string, string> = {}): Settings =>
  new Settings(
    Object.entries({
      "gpg.format": "ssh",
      "user.signingkey": "ssh-ed25519 AAAA",
      "gpg.ssh.program": path.join(root, "signer"),
      "core.excludesfile": path.join(root, "ignore"),
      ...over,
    }).map(([key, value]) => ({ key, value, origin: "" })),
  );

async function start(of: SettingsOf = async () => settings(), limit?: number): Promise<void> {
  await signing?.close();
  signing = new Signing(fspath.newAbs(path.join(root, "signing")), of, limit);
  const ready = await signing.prepare("a");
  requests = ready.requests.toString();
  env = {
    ...Object.fromEntries(ready.env.map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)])),
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_EDITOR: "true",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
}

const raw = (...args: string[]): Promise<RunResult> => run("git", ["-C", repo, ...args], { env });

async function git(...args: string[]): Promise<string> {
  const r = await raw(...args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trimEnd();
}

async function commit(file: string): Promise<void> {
  writeFileSync(path.join(repo, file), file);
  await git("add", file);
  await git("commit", "-m", file);
}

// 署名の付いていないコミットの題。
async function unsigned(): Promise<string[]> {
  const out: string[] = [];
  for (const id of (await git("rev-list", "--all")).split("\n")) {
    const body = await git("cat-file", "commit", id);
    if (!body.includes("\ngpgsig ")) out.push(body.slice(body.indexOf("\n\n") + 2));
  }
  return out;
}

const signs = () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []);

describe.skipIf(!usable)("Signing", () => {
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-signing-")));
    log = path.join(root, "log");
    repo = path.join(root, "repo");
    signer();
    writeFileSync(path.join(root, "ignore"), "*.log");
    // 中の git が見る利用者の設定。取り次ぎは環境変数で渡すので、利用者のプログラムは呼ばれない
    writeFileSync(
      path.join(root, "gitconfig"),
      '[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = /bin/false\n[user]\n\tsigningkey = ssh-ed25519 AAAA\n',
    );
    await start();
    await run("git", ["init", "-q", "-b", "main", repo], { env });
  });
  afterEach(async () => {
    await signing.close();
    rmSync(root, { recursive: true, force: true });
  });

  test(
    "コミットを作るどの操作でも、最初から署名が付く",
    async () => {
      await commit("a");
      await commit("b");
      await git("commit", "--amend", "-m", "b2");
      await git("branch", "side", "HEAD~1");
      await commit("c");
      const main = await git("rev-parse", "HEAD");
      await git("symbolic-ref", "HEAD", "refs/heads/side");
      await git("reset", "--hard", "-q");
      await commit("d");
      await git("cherry-pick", main);
      await git("revert", "--no-edit", "HEAD");
      await git("merge", "--no-ff", "-m", "m", "main");
      await commit("e");
      await commit("f");
      await run("git", ["-C", repo, "rebase", "-i", "HEAD~2"], {
        env: { ...env, GIT_SEQUENCE_EDITOR: "sed -i.bak -e 's/^pick/reword/'" },
      });
      await git("rebase", "--onto", "HEAD~2", "HEAD~1");
      // 衝突を直して続ける
      await git("branch", "-f", "other", "HEAD");
      writeFileSync(path.join(repo, "f"), "1");
      await git("commit", "-am", "x1");
      await git("symbolic-ref", "HEAD", "refs/heads/other");
      await git("reset", "--hard", "-q");
      writeFileSync(path.join(repo, "f"), "2");
      await git("commit", "-am", "x2");
      expect((await raw("rebase", "side")).code).not.toBe(0);
      writeFileSync(path.join(repo, "f"), "3");
      await git("add", "f");
      await git("rebase", "--continue");
      expect(await unsigned()).toEqual([]);
      await git("tag", "-a", "v1", "-m", "v1");
      expect(await git("cat-file", "tag", "v1")).toContain("-----BEGIN SSH SIGNATURE-----");
    },
    timeout,
  );

  test(
    "プログラムには、鍵の写しと対象の写しだけを渡す",
    async () => {
      await commit("a");
      expect(signs()).toHaveLength(1);
      expect(signs()[0]).toMatch(
        new RegExp(`^-Y sign -n git -f ${root}/signing/work-[^/ ]+/key\\.pub -U ${root}/signing/work-[^/ ]+/payload$`),
      );
      await start(async () => settings({ "user.signingkey": "/k/id.pub" }));
      await commit("b");
      expect(signs()[1]).toMatch(/^-Y sign -n git -f \/k\/id\.pub \S+\/payload$/);
      expect(readdirSync(path.join(root, "signing"))).toEqual(["a"]);
    },
    timeout,
  );

  test(
    "断られたらコミットも失敗し、理由が出て、ブランチは動かず、次は通る",
    async () => {
      await commit("a");
      const before = await git("rev-parse", "HEAD");
      writeFileSync(path.join(root, "mode"), "deny");
      const r = await raw("commit", "--allow-empty", "-m", "b");
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain("tsumugi: 署名できません: 承認されませんでした");
      expect(await git("rev-parse", "HEAD")).toBe(before);
      expect(existsSync(path.join(repo, ".git", "index.lock"))).toBe(false);
      rmSync(path.join(root, "mode"));
      await git("commit", "--allow-empty", "-m", "b");
      expect(await unsigned()).toEqual([]);
    },
    timeout,
  );

  test(
    "承認が来なければ、外は上限で止め、中のコミットは失敗する",
    async () => {
      await start(undefined, 500);
      writeFileSync(path.join(root, "mode"), "hang");
      const r = await raw("commit", "--allow-empty", "-m", "a");
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain("tsumugi: 署名できません: 承認を待つ上限を過ぎました");
    },
    timeout,
  );

  test(
    "返事が無ければ、取り次ぎが自分の上限で失敗し、要求を残さない",
    async () => {
      await signing.close();
      const relay = path.join(root, "relay");
      writeFileSync(relay, relayScript(path.join(root, "signing", "a"), 1));
      chmodSync(relay, 0o755);
      writeFileSync(path.join(root, "buf"), "x");
      const r = await run(relay, ["-Y", "sign", "-n", "git", "-f", "k", path.join(root, "buf")]);
      expect(r.code).toBe(1);
      expect(r.stderr).toStartWith("tsumugi: 署名を待つ上限を過ぎました");
      expect(readdirSync(requests)).toEqual([]);
    },
    timeout,
  );

  test(
    "並べて頼んでも、返事が取り違わない",
    async () => {
      const bufs = Array.from({ length: 8 }, (_, i) => {
        const f = path.join(root, `buf${i}`);
        const who = `t <t@example.com> ${i} +0000`;
        writeFileSync(f, `tree ${"a".repeat(40)}\nauthor ${who}\ncommitter ${who}\n\n${i}\n`);
        return f;
      });
      const relay = path.join(root, "signing", "a", "relay");
      await Promise.all(bufs.map((f) => run(relay, ["-Y", "sign", "-n", "git", "-f", "k", f])));
      for (const f of bufs) {
        const sum = (await run("cksum", [], { stdin: readFileSync(f, "utf8") })).stdout.replaceAll(" ", "").trimEnd();
        expect(readFileSync(`${f}.sig`, "utf8")).toContain(`\n${sum}\n`);
      }
    },
    timeout,
  );

  test(
    "コミットでもタグでもない要求では、署名のプログラムを呼ばない",
    async () => {
      const who = "t <t@example.com> 1 +0000";
      const good = `/x\ntree ${"a".repeat(40)}\nauthor ${who}\ncommitter ${who}\n\nx\n`;
      const secret = path.join(root, "secret");
      writeFileSync(secret, good);
      const put = (id: string) => path.join(requests, `${id}.req`);
      writeFileSync(put("aaaaaaaaaa"), "/x\nssh の認証の文\n");
      writeFileSync(put("bbbbbbbbbb"), `/x\nおとり\n${good}`);
      writeFileSync(put("cccccccccc"), good + "x".repeat(1 << 20));
      symlinkSync(secret, put("dddddddddd"));
      mkdirSync(put("eeeeeeeeee"));
      await run("mkfifo", [put("ffffffffff")]);
      writeFileSync(put("だめ"), good);
      const res = path.join(root, "signing", "a", "res");
      for (let i = 0; i < 100 && readdirSync(res).length < 6; i++) await Bun.sleep(50);
      expect(readdirSync(res).sort()).toEqual(["a", "b", "c", "d", "e", "f"].map((c) => `${c.repeat(10)}.err`));
      expect(signs()).toEqual([]);
      // 名前の違うものは見ない
      expect(readdirSync(requests)).toEqual(["だめ.req"]);
      expect(readFileSync(secret, "utf8")).toBe(good);
    },
    timeout,
  );

  test(
    "見出しの行がとても長い要求でも、すぐに断る",
    async () => {
      const line = `author ${" <".repeat(200_000)}`;
      const res = path.join(root, "signing", "a", "res");
      const from = performance.now();
      writeFileSync(path.join(requests, "aaaaaaaaaa.req"), `/x\ntree ${"a".repeat(40)}\n${line}\n`);
      while (!existsSync(path.join(res, "aaaaaaaaaa.err")) && performance.now() - from < 20_000) await Bun.sleep(20);
      expect(performance.now() - from).toBeLessThan(2000);
      expect(signs()).toEqual([]);
    },
    timeout,
  );

  test(
    "1 つの置き場に要求が溜まっていても、ほかの置き場は 1 つ待つだけで順が来る",
    async () => {
      const order: string[] = [];
      await start(async (id, cwd) => {
        if (cwd !== "") order.push(id);
        return settings();
      });
      const other = (await signing.prepare("b")).requests.toString();
      const who = "t <t@example.com> 1 +0000";
      const body = `/x\ntree ${"a".repeat(40)}\nauthor ${who}\ncommitter ${who}\n\nx\n`;
      for (const c of "abcdef") writeFileSync(path.join(requests, `${c.repeat(10)}.req`), body);
      writeFileSync(path.join(other, "aaaaaaaaaa.req"), body);
      for (let i = 0; i < 200 && order.length < 7; i++) await Bun.sleep(20);
      expect(order).toHaveLength(7);
      expect(order.indexOf("b")).toBeLessThan(3);
    },
    timeout,
  );

  test(
    "置き場ごとに、その持ち場の設定で署名する。中の git の作業の場所も渡る",
    async () => {
      const seen: string[] = [];
      await start(async (id, cwd) => {
        seen.push(`${id} ${cwd}`);
        return settings();
      });
      const other = await signing.prepare("b");
      expect(other.requests.toString()).not.toBe(requests);
      await commit("a");
      expect(seen).toEqual(["a ", "b ", `a ${repo}`]);
    },
    timeout,
  );

  test(
    "ssh のほかの署名と、鍵の無い設定は断る",
    async () => {
      for (const [over, want] of [
        [{ "gpg.format": "openpgp" }, "ssh のほかの署名（gpg.format）には対応していません"],
        [{ "user.signingkey": "" }, "署名の鍵（user.signingkey）が設定されていません"],
      ] as const) {
        await start(async () => settings(over));
        const r = await raw("commit", "--allow-empty", "-m", "a");
        expect(r.stderr).toContain(`tsumugi: 署名できません: ${want}`);
      }
      expect(signs()).toEqual([]);
    },
    timeout,
  );

  test(
    "無視の一覧は、利用者のものに身代わりの名前を足したもの",
    async () => {
      writeFileSync(path.join(repo, "x.log"), "x");
      writeFileSync(path.join(repo, "y"), "y");
      mkdirSync(path.join(repo, "sub"));
      writeFileSync(path.join(repo, "sub", ".bashrc"), "z");
      await run("mkfifo", [path.join(repo, ".bashrc")]);
      await git("add", "-A");
      expect(await git("ls-files")).toBe("sub/.bashrc\ny");
    },
    timeout,
  );

  test(
    "無視の一覧が設定に無ければ、XDG_CONFIG_HOME か ~/.config のものを使う",
    async () => {
      const before = [process.env["XDG_CONFIG_HOME"], process.env["HOME"]] as const;
      const ignore = path.join(root, "signing", "a", "ignore");
      try {
        const none = async () => new Settings([]);
        for (const [dir, xdg] of [
          ["xdg", path.join(root, "xdg")],
          ["home/.config", ""],
        ] as const) {
          mkdirSync(path.join(root, dir, "git"), { recursive: true });
          writeFileSync(path.join(root, dir, "git", "ignore"), `${dir}\n`);
          process.env["XDG_CONFIG_HOME"] = xdg;
          process.env["HOME"] = path.join(root, "home");
          await start(none);
          expect(readFileSync(ignore, "utf8")).toStartWith(`${dir}\n/.bash_profile\n`);
        }
      } finally {
        for (const [i, k] of ["XDG_CONFIG_HOME", "HOME"].entries()) {
          if (before[i] === undefined) delete process.env[k];
          else process.env[k] = before[i];
        }
      }
    },
    timeout,
  );

  test(
    "前に動いたときの要求と返事は、始めるときに消す",
    async () => {
      await signing.close();
      writeFileSync(path.join(requests, "aaaaaaaaaa.req"), "x");
      await start();
      expect(readdirSync(requests)).toEqual([]);
    },
    timeout,
  );
});
