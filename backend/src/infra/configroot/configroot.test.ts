import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import { commitFile, gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "../git/helpers.test";
import { ConfigRoots } from "./configroot";

setup();

const failed = "エージェントに読ませる設定を用意できません: ";
const win = process.platform === "win32";

let savedLocale: string | undefined;
let spies: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  // git の標準エラーを丸ごと比べるので、翻訳させない
  savedLocale = process.env["LC_ALL"];
  process.env["LC_ALL"] = "C";
  spies = (["warn", "error"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
});

afterEach(() => {
  if (savedLocale === undefined) delete process.env["LC_ALL"];
  else process.env["LC_ALL"] = savedLocale;
  for (const s of spies) s.mockRestore();
});

type Env = {
  roots: ConfigRoots;
  root: string;
  dir: string; // 一時フォルダ(origin と本体と写しの親)
  clone: string; // リポジトリの本体
  a: agent.Agent;
  copy: string; // a の写し
};

function newAgent(clone: string, base = "main"): agent.Agent {
  return agent.newAgent(
    agent.newID(),
    agent.newName("tsumugi"),
    repo.newPath(clone),
    fspath.newAbs(clone),
    fspath.newAbs(path.join(path.dirname(clone), "worktree")),
    undefined,
    name(base),
    "approved",
  );
}

// 日本語と空白の入ったパスに、origin と本体と写しの置き場所を作る。
async function newEnv(platform: NodeJS.Platform = "darwin"): Promise<Env> {
  const dir = path.join(tempDir(), "置き 場");
  const { clone } = await newOriginAndClone(dir, "repo");
  const root = path.join(dir, "config-roots");
  const roots = new ConfigRoots(fspath.newAbs(root), platform);
  const a = newAgent(clone.toString());
  return { roots, root, dir, clone: clone.toString(), a, copy: roots.dir(a.id).toString() };
}

function read(...p: string[]): string {
  return readFileSync(path.join(...p), "utf8");
}

function write(dir: string, rel: string, body: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), body);
}

async function commitAndPush(clone: string, rel: string, body: string): Promise<void> {
  write(clone, rel, body);
  await gitT(clone, "add", "-f", rel);
  await gitT(clone, "commit", "-m", rel);
  await gitT(clone, "push", "origin", "main");
}

async function registered(clone: string): Promise<string[]> {
  const out = await gitT(clone, "worktree", "list", "--porcelain");
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => path.resolve(l.slice("worktree ".length)));
}

async function adminDir(copy: string): Promise<string> {
  return gitT(copy, "rev-parse", "--path-format=absolute", "--git-dir");
}

// 本体の HEAD、状態、追跡しているファイル。
async function snapshot(clone: string): Promise<string[]> {
  return [
    await gitT(clone, "rev-parse", "HEAD"),
    await gitT(clone, "symbolic-ref", "HEAD"),
    await gitT(clone, "status", "--porcelain", "--ignored"),
    read(clone, "README"),
  ];
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

describe.skipIf(!hasGit)("ConfigRoots.prepare", () => {
  test(
    "origin のベースの中身を detached で作り、本体は変えない",
    async () => {
      const e = await newEnv();
      // 本体には、push していないコミットと、作業中の変更がある
      await commitFile(e.clone, "local-only");
      write(e.clone, "README", "作業中");
      write(e.clone, "untracked", "x");
      const before = await snapshot(e.clone);

      await e.roots.prepare(e.a);

      expect(e.copy).toBe(path.join(e.root, e.a.id.toString()));
      expect(read(e.copy, "README")).toBe("README");
      expect(existsSync(path.join(e.copy, "local-only"))).toBe(false);
      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(await gitT(e.clone, "rev-parse", "origin/main"));
      expect(await gitT(e.copy, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(await snapshot(e.clone)).toEqual(before);
    },
    timeout,
  );

  test(
    "2 回目は、書き換え、追跡外、無視されるファイル、ネストしたリポを戻し、リンクの先は残す",
    async () => {
      const e = await newEnv();
      await commitAndPush(e.clone, ".gitignore", "ignored\n");
      await e.roots.prepare(e.a);
      const outside = path.join(e.dir, "外");
      write(outside, "keep", "keep");

      write(e.copy, "README", "書き換え");
      write(e.copy, "untracked", "x");
      write(e.copy, "ignored", "x");
      write(e.copy, ".claude/settings.json", "{}");
      mkdirSync(path.join(e.copy, "nested"));
      await gitT(path.join(e.copy, "nested"), "init");
      write(e.copy, "nested/file", "x");
      symlinkSync(outside, path.join(e.copy, "link"), "junction");
      await gitT(e.copy, "switch", "-c", "from-hook");

      await e.roots.prepare(e.a);

      expect(readdirSync(e.copy).sort()).toEqual([".git", ".gitignore", "README"]);
      expect(read(e.copy, "README")).toBe("README");
      expect(await gitT(e.copy, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(read(outside, "keep")).toBe("keep");
    },
    timeout,
  );

  test(
    "origin のベースが進めば追いつき、無くなっても写しがあれば今のコミットに戻して続ける",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      await commitAndPush(e.clone, "next", "next");
      await e.roots.prepare(e.a);
      expect(read(e.copy, "next")).toBe("next");

      await gitT(e.clone, "update-ref", "-d", "refs/remotes/origin/main");
      write(e.copy, "next", "書き換え");
      write(e.copy, "untracked", "x");
      await e.roots.prepare(e.a);
      expect(read(e.copy, "next")).toBe("next");
      expect(existsSync(path.join(e.copy, "untracked"))).toBe(false);
    },
    timeout,
  );

  test(
    "origin のベースも写しも無ければ、パスを出さない ConflictError",
    async () => {
      const e = await newEnv();
      const a = newAgent(e.clone, "gone");
      const err = await caught(e.roots.prepare(a));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        "いまの状態ではできません: " + failed + "fatal: invalid reference: refs/remotes/origin/gone",
      );
      expect(existsSync(e.roots.dir(a.id).toString())).toBe(false);
    },
    timeout,
  );

  test(
    "git の標準エラーに入るパスは伏せる",
    async () => {
      const e = await newEnv();
      const gone = newAgent(path.join(e.dir, "gone-repo"));
      const err = await caught(e.roots.prepare(gone));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toContain(failed);
      expect((err as Error).message).toContain("本体");
      expect((err as Error).message).not.toContain("置き 場");
    },
    timeout,
  );

  test.each([
    [
      "フォルダだけ消えた",
      async (e: Env) => {
        rmSync(e.copy, { recursive: true, force: true });
      },
    ],
    [
      "index.lock が残った",
      async (e: Env) => {
        writeFileSync(path.join(await adminDir(e.copy), "index.lock"), "");
      },
    ],
    [
      ".git が壊れた",
      async (e: Env) => {
        rmSync(path.join(e.copy, ".git"));
        writeFileSync(path.join(e.copy, ".git"), "こわれた");
      },
    ],
    [
      // worktree add を途中で止めると、登録に locked が残る
      "作りかけの登録が locked のまま残った",
      async (e: Env) => {
        writeFileSync(path.join(await adminDir(e.copy), "locked"), "initializing");
        rmSync(path.join(e.copy, ".git"));
      },
    ],
  ])(
    "%s ときは作り直す",
    async (_, breakIt) => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      await breakIt(e);
      write(e.dir, "config-roots/other/keep", "keep");

      await e.roots.prepare(e.a);

      expect(read(e.copy, "README")).toBe("README");
      expect(await gitT(e.copy, "status", "--porcelain")).toBe("");
      expect(existsSync(path.join(await adminDir(e.copy), "index.lock"))).toBe(false);
      expect(read(e.root, "other", "keep")).toBe("keep");
    },
    timeout,
  );

  test(
    "写しの .git が無くなっても、親のフォルダのリポを書き換えない",
    async () => {
      const e = await newEnv();
      // 置き場所の親が、たまたまリポジトリ(ホームを git で管理しているなど)
      await gitT(e.dir, "init", "-b", "main");
      write(e.dir, "mine", "mine");
      await gitT(e.dir, "add", "mine");
      await gitT(e.dir, "commit", "-m", "mine");
      write(e.dir, "mine", "作業中");
      write(e.dir, "untracked", "x");
      await e.roots.prepare(e.a);
      rmSync(path.join(e.copy, ".git"));

      await e.roots.prepare(e.a);

      expect(read(e.dir, "mine")).toBe("作業中");
      expect(read(e.dir, "untracked")).toBe("x");
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test(
    "写しの .git が本体を指していても、本体を書き換えない",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      write(e.clone, "README", "作業中");
      writeFileSync(path.join(e.copy, ".git"), `gitdir: ${path.join(e.clone, ".git")}\n`);
      const before = await snapshot(e.clone);

      await e.roots.prepare(e.a);

      expect(await snapshot(e.clone)).toEqual(before);
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test.each(["junction", "file"] as const)(
    "置き場所が %s なら、行き先に触れずに作る",
    async (kind) => {
      const e = await newEnv();
      const outside = path.join(e.dir, "外");
      write(outside, "keep", "keep");
      mkdirSync(e.root, { recursive: true });
      if (kind === "junction") symlinkSync(outside, e.copy, "junction");
      else writeFileSync(e.copy, "x");

      await e.roots.prepare(e.a);

      expect(lstatSync(e.copy).isDirectory()).toBe(true);
      expect(read(e.copy, "README")).toBe("README");
      expect(readdirSync(outside)).toEqual(["keep"]);
    },
    timeout,
  );

  test(
    "取り消し済みなら何も作らずに reason で投げ、次は成功する",
    async () => {
      const e = await newEnv();
      const reason = new Error("取り消し");
      await expect(e.roots.prepare(e.a, AbortSignal.abort(reason))).rejects.toBe(reason);
      expect(existsSync(e.copy)).toBe(false);
      await e.roots.prepare(e.a);
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test.skipIf(win)(
    "作っている途中で取り消すと、半端を残さず、次は成功する",
    async () => {
      const e = await newEnv();
      const marker = path.join(e.dir, "hook-started");
      const hook = path.join(e.clone, ".git", "hooks", "post-checkout");
      writeFileSync(hook, `#!/bin/sh\n: > '${marker}'\nexec sleep 3\n`);
      chmodSync(hook, 0o755);
      const c = new AbortController();
      const reason = new Error("取り消し");
      const p = e.roots.prepare(e.a, c.signal);
      const rejected = expect(p).rejects.toBe(reason);
      while (!existsSync(marker)) await new Promise((r) => setTimeout(r, 20));
      c.abort(reason);
      await rejected;

      expect(existsSync(e.copy)).toBe(false);
      expect(await registered(e.clone)).toEqual([path.resolve(e.clone)]);
      rmSync(hook);
      await e.roots.prepare(e.a);
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test(
    "失敗しても、後ろに並んだ呼び出しは進む",
    async () => {
      const e = await newEnv();
      const bad = e.roots.prepare(newAgent(e.clone, "gone"));
      const good = e.roots.prepare(e.a);
      await expect(bad).rejects.toBeInstanceOf(ConflictError);
      await good;
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test(
    "同じリポの 5 人を同時に作れる",
    async () => {
      const e = await newEnv();
      const agents = Array.from({ length: 5 }, () => newAgent(e.clone));
      await Promise.all(agents.map((a) => e.roots.prepare(a)));
      for (const a of agents) expect(read(e.roots.dir(a.id).toString(), "README")).toBe("README");
    },
    timeout,
  );
});

describe.skipIf(!hasGit)("ConfigRoots.prepare の settings.local.json", () => {
  const rel = ".claude/settings.local.json";

  test(
    "macOS では本体のファイルを写し、本体から消えれば写しにも残さない",
    async () => {
      const e = await newEnv("darwin");
      write(e.clone, rel, '{"a":1}');
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe('{"a":1}');
      if (!win) expect(statSync(path.join(e.copy, rel)).mode & 0o777).toBe(0o600);

      write(e.clone, rel, '{"a":2}');
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe('{"a":2}');

      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test(
    "macOS 以外では写さない",
    async () => {
      const e = await newEnv("win32");
      write(e.clone, rel, "{}");
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test(
    "リポが追跡しているものは、本体に無ければそのまま残し、本体の普通のファイルがあれば置き換える",
    async () => {
      const e = await newEnv("darwin");
      await commitAndPush(e.clone, rel, "tracked");
      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("tracked");

      write(e.clone, rel, "mine");
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("mine");

      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("tracked");
    },
    timeout,
  );

  test.skipIf(win)(
    "本体のファイルがリンクなら写さない",
    async () => {
      const e = await newEnv("darwin");
      write(e.dir, "secret", "secret");
      mkdirSync(path.join(e.clone, ".claude"));
      symlinkSync(path.join(e.dir, "secret"), path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test.skipIf(win)(
    "写す先がリポの追跡するリンクなら、行き先に書かない",
    async () => {
      const e = await newEnv("darwin");
      const outside = path.join(e.dir, "外");
      write(outside, "target", "keep");
      mkdirSync(path.join(e.clone, ".claude"));
      symlinkSync(path.join(outside, "target"), path.join(e.clone, rel));
      await gitT(e.clone, "add", "-f", rel);
      await gitT(e.clone, "commit", "-m", "link");
      await gitT(e.clone, "push", "origin", "main");
      rmSync(path.join(e.clone, rel));
      write(e.clone, rel, "mine");

      await e.roots.prepare(e.a);

      expect(read(outside, "target")).toBe("keep");
      expect(read(e.copy, rel)).toBe("mine");
    },
    timeout,
  );

  test.skipIf(win)(
    "写す先の .claude がリンクなら写さない",
    async () => {
      const e = await newEnv("darwin");
      const outside = path.join(e.dir, "外");
      mkdirSync(outside);
      symlinkSync(outside, path.join(e.clone, ".claude"));
      await gitT(e.clone, "add", "-f", ".claude");
      await gitT(e.clone, "commit", "-m", "link");
      await gitT(e.clone, "push", "origin", "main");
      rmSync(path.join(e.clone, ".claude"));
      write(e.clone, rel, "mine");

      await e.roots.prepare(e.a);

      expect(readlinkSync(path.join(e.copy, ".claude"))).toBe(outside);
      expect(readdirSync(outside)).toEqual([]);
    },
    timeout,
  );
});

describe.skipIf(!hasGit)("ConfigRoots.remove", () => {
  test(
    "フォルダと登録を消し、2 回目も投げず、ほかの消えた worktree の登録は残す",
    async () => {
      const e = await newEnv();
      const other = path.join(e.dir, "ほかの作業場所");
      await gitT(e.clone, "worktree", "add", "--detach", other);
      const otherReal = realpathSync(other);
      rmSync(other, { recursive: true, force: true });
      await e.roots.prepare(e.a);
      appendFileSync(path.join(e.copy, "README"), "変更");
      write(e.copy, "untracked", "x");

      await e.roots.remove(e.a);
      await e.roots.remove(e.a);

      expect(existsSync(e.copy)).toBe(false);
      expect(await registered(e.clone)).toEqual([path.resolve(e.clone), otherReal]);
    },
    timeout,
  );

  test(
    "フォルダが先に消えていても、登録を消す",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      rmSync(e.copy, { recursive: true, force: true });
      await e.roots.remove(e.a);
      expect(await registered(e.clone)).toEqual([path.resolve(e.clone)]);
    },
    timeout,
  );

  test(
    "本体が無ければ、フォルダだけ消す",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      rmSync(e.clone, { recursive: true, force: true });
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );

  test(
    "置き場所がリンクなら、リンクだけを消す",
    async () => {
      const e = await newEnv();
      const outside = path.join(e.dir, "外");
      write(outside, "keep", "keep");
      mkdirSync(e.root, { recursive: true });
      symlinkSync(outside, e.copy, "junction");
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
      expect(read(outside, "keep")).toBe("keep");
    },
    timeout,
  );

  test(
    "一度も作っていなければ何もしない",
    async () => {
      const e = await newEnv();
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );
});
