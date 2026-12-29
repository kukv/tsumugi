// 展開した LFS のファイルを、置き場のポインタと比べることを確かめる。
// git-lfs が無くても流せるよう、実体を返すだけの filter で代わりをする。本物は、入っている所でだけ確かめる。
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { Git, gitT, hasGit, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);
const hash = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const pointer = (body: string, ext = "") =>
  `version https://git-lfs.github.com/spec/v1\n${ext}oid sha256:${hash(body)}\nsize ${Buffer.byteLength(body)}\n`;
const wrong =
  'いまの状態ではできません: LFS のファイルの中身が、元にするコミットと違います: "絵 1.bin"。リポジトリの本体で git lfs fsck を実行してから、やり直してください';

// prepare は、LFS のファイル「絵 1.bin」を持つ origin と clone を作る。smudged は、展開で filter が返す中身。
async function prepare(text: string, smudged: string | undefined) {
  const { clone } = await newOriginAndClone();
  const repo = clone.toString();
  writeFileSync(path.join(repo, ".gitattributes"), "*.bin filter=lfs -text\n");
  writeFileSync(path.join(repo, "絵 1.bin"), text);
  await gitT(repo, "add", ".");
  await gitT(repo, "commit", "-m", "lfs");
  await gitT(repo, "push", "origin", "main");
  if (smudged !== undefined) {
    const file = path.join(tempDir(), "body").replaceAll("\\", "/");
    writeFileSync(file, smudged);
    await gitT(repo, "config", "filter.lfs.smudge", `cat '${file}'`);
  }
  return clone;
}

async function expand(clone: fspath.Abs) {
  const wt = fspath.newAbs(path.join(tempDir(), "wt"));
  const error = await new Git().addDetachedWorktree(clone, wt, name("main")).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (error !== undefined) expect(existsSync(wt.toString())).toBe(false);
  return { error, body: () => readFileSync(path.join(wt.toString(), "絵 1.bin"), "utf8") };
}

describe("展開した LFS のファイル", () => {
  for (const [what, smudged, ok] of [
    ["ポインタの指す中身なら通す", "GOOD", true],
    ["大きさが同じでも、中身が違えば失敗する", "EVIL", false],
    ["大きさが違えば失敗する", "LARGER", false],
    ["ポインタのまま(実体を取らない)なら通す", undefined, true],
  ] as const) {
    it(
      what,
      async () => {
        const got = await expand(await prepare(pointer("GOOD"), smudged));
        if (ok) {
          expect(got.error).toBeUndefined();
          expect(got.body()).toBe(smudged ?? pointer("GOOD"));
        } else {
          expect(got.error).toBeInstanceOf(ConflictError);
          expect((got.error as Error).message).toBe(wrong);
        }
      },
      timeout,
    );
  }

  it(
    "違うと分かったら、post-checkout フックを動かさない",
    async () => {
      const clone = await prepare(pointer("GOOD"), "EVIL");
      const mark = path.join(tempDir(), "ran").replaceAll("\\", "/");
      writeFileSync(clone.join(".git", "hooks", "post-checkout").toString(), `#!/bin/sh\necho ran >'${mark}'\n`, {
        mode: 0o755,
      });
      expect((await expand(clone)).error).toBeInstanceOf(ConflictError);
      expect(existsSync(mark)).toBe(false);
    },
    timeout,
  );

  it(
    "lfs.extension を使うファイルは比べない",
    async () => {
      const clone = await prepare(pointer("GOOD", `ext-0-x sha256:${hash("PLAIN")}\n`), "PLAIN");
      expect((await expand(clone)).error).toBeUndefined();
    },
    timeout,
  );
});

// 大文字と小文字を区別しないファイルシステムでは、2 つのパスが 1 つのファイルになる。区別するなら、別々に比べる。
describe("大文字と小文字だけが違うファイル", () => {
  // prepare は、A.bin と a.bin を持つコミットを origin に置く。中身は filter がポインタを見て返す(壊すときは別の中身)。
  async function prepare(second: string, broken: boolean) {
    const { clone } = await newOriginAndClone();
    const repo = clone.toString();
    const dir = tempDir();
    const blob = async (body: string) => {
      const file = path.join(dir, "blob");
      writeFileSync(file, body);
      return gitT(repo, "hash-object", "-w", "--no-filters", file);
    };
    const add = (name: string, id: string) =>
      gitT(repo, "update-index", "--add", "--cacheinfo", `100644,${id},${name}`);
    await add(".gitattributes", await blob("*.bin filter=lfs -text\n"));
    await add("A.bin", await blob(pointer("GOOD")));
    await add("a.bin", await blob(second));
    await gitT(repo, "commit", "-m", "case");
    await gitT(repo, "push", "origin", "main");
    const script = path.join(dir, "smudge.sh").replaceAll("\\", "/");
    const line = (body: string) => `*${hash(body)}*) printf %s ${broken ? "EVIL" : body} ;;`;
    writeFileSync(script, `p=$(cat)\ncase "$p" in\n${line("GOOD")}\n${line("FINE")}\n*) printf %s "$p" ;;\nesac\n`);
    await gitT(repo, "config", "filter.lfs.smudge", `sh '${script}'`);
    return clone;
  }

  it(
    "どちらかのポインタの指す中身なら通す",
    async () => {
      expect((await expand(await prepare(pointer("FINE"), false))).error).toBeUndefined();
    },
    timeout,
  );

  it(
    "どちらとも違えば失敗する",
    async () => {
      const { error } = await expand(await prepare(pointer("FINE"), true));
      expect((error as Error).message).toContain("LFS のファイルの中身が、元にするコミットと違います");
    },
    timeout,
  );

  it(
    "重なる相手が LFS でなくても、展開を失敗にしない",
    async () => {
      expect((await expand(await prepare("PLAIN", false))).error).toBeUndefined();
    },
    timeout,
  );
});

describe.skipIf(Bun.which("git-lfs") === null)("本物の git-lfs", () => {
  it(
    "手元の実体が元のままなら通し、同じ大きさの別の中身なら失敗する",
    async () => {
      const { clone } = await newOriginAndClone();
      const repo = clone.toString();
      await gitT(repo, "lfs", "install", "--local");
      await gitT(repo, "lfs", "track", "*.bin");
      writeFileSync(path.join(repo, "絵 1.bin"), "GOOD");
      await gitT(repo, "add", ".");
      await gitT(repo, "commit", "-m", "lfs");
      await gitT(repo, "push", "origin", "main");
      const good = await expand(clone);
      expect(good.error).toBeUndefined();
      expect(good.body()).toBe("GOOD");
      const oid = hash("GOOD");
      const dir = path.join(repo, ".git", "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4));
      expect(existsSync(path.join(dir, oid))).toBe(true);
      writeFileSync(path.join(dir, oid), "EVIL");
      const bad = await expand(clone);
      expect(bad.error).toBeInstanceOf(ConflictError);
      expect((bad.error as Error).message).toBe(wrong);
    },
    timeout,
  );
});
