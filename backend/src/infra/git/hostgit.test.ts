// サンドボックスの外で流す git。本物の git と、一時ディレクトリの裸の origin で確かめる。
import { beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Place } from "../../app/task/publish";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type * as task from "../../domain/task/task";
import { standIns } from "./excludes";
import { gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";
import { HostGit } from "./hostgit";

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

// 署名が付いているように見えるコミットを作る(鍵は使わない)。
async function commit(file: string, signed = true): Promise<string> {
  writeFileSync(path.join(e.wt, file), file);
  await gitT(e.wt, "add", file);
  await gitT(e.wt, "commit", "-m", file);
  if (!signed) return gitT(e.wt, "rev-parse", "HEAD");
  const raw = await gitT(e.wt, "cat-file", "commit", "HEAD");
  const obj = path.join(e.root, "obj");
  writeFileSync(
    obj,
    `${raw.replace("\n\n", "\ngpgsig -----BEGIN SSH SIGNATURE-----\n AAAA\n -----END SSH SIGNATURE-----\n\n")}\n`,
  );
  const sha = await gitT(e.wt, "hash-object", "-t", "commit", "-w", obj);
  await gitT(e.wt, "update-ref", "HEAD", sha);
  return sha;
}

// 送るまで。送ってよいかの判断(domain)は通さない。
async function push(lease?: string): Promise<void> {
  const out = await e.git.inspect(e.place, own);
  await e.git.push(e.place, own, out.sha, lease);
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
      user("[commit]\n\tgpgsign = true\n");
      expect((await e.git.inspect(e.place, own)).unsigned).toEqual([c, a]);
    },
    timeout,
  );

  test(
    "commit-graph で親を偽っても、署名の無いコミットを見つける",
    async () => {
      const a = await commit("a", false);
      await commit("b");
      user("[commit]\n\tgpgsign = true\n");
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
    "tag.gpgsign が有効なら、署名の無いタグを挙げる",
    async () => {
      await commit("a");
      user("[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n");
      await gitT(e.wt, "-c", "tag.gpgsign=false", "tag", "v1");
      const v1: task.PushTarget = { kind: "tag", name: name("v1") };
      expect((await e.git.inspect(e.place, v1)).unsignedTag).toBe(true);
      const body = path.join(e.root, "tag");
      const head = await gitT(e.wt, "rev-parse", "HEAD");
      writeFileSync(
        body,
        `object ${head}\ntype commit\ntag v2\ntagger t <t@example.com> 1 +0000\n\nv2\n-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----\n`,
      );
      await gitT(e.wt, "update-ref", "refs/tags/v2", await gitT(e.wt, "hash-object", "-t", "tag", "-w", body));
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
      await gitT(e.wt, "reset", "--hard", "HEAD~1");
      const second = await commit("b");
      const plain = await caught(push());
      expect(plain).toBeInstanceOf(ConflictError);
      expect(plain.message).toStartWith("いまの状態ではできません: git push に失敗しました: ");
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
    test.skipIf(!jail)(
      "参照の置き場が外へのリンクに差し替わっても、外のファイルは変わらない",
      async () => {
        const sha = await commit("a");
        const outside = path.join(e.root, "outside");
        mkdirSync(outside);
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
      const { run } = await import("../proc/proc");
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
});
