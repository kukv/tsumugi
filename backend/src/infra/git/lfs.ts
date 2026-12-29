// 展開した Git LFS のファイルが、元にするコミットの指す中身かを確かめる。
// LFS の実体は本体の .git/lfs にあってエージェントが書けるので、.git/objects を避けて展開しても守れない。
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { ConflictError, quote } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { equalFold } from "../../domain/strings";

// ポインタの大きさの上限。git-lfs は、これより大きいファイルをポインタとして読まない。
const maxPointer = 1024;

// 元にするコミットのファイル 1 つ。LFS でなければ pointer は undefined。
type Entry = { readonly file: string; readonly pointer: Pointer | undefined };
type Pointer = { readonly oid: string; readonly size: number; readonly text: string };

// checkLfs は、store にあるポインタを全部読み、worktree の同じパスのファイルの大きさと sha256 を比べる。違えば投げる。
// ポインタのままのファイル(実体を取らない設定)は通す。どのファイルが LFS かは、属性の設定をエージェントが変えられるので、ポインタの形で見分ける。
// lfs.extension を使うファイルは、展開した中身とポインタの値がもともと違うので比べられず、ログに残すだけにする。
// git は store の中で git を流して標準出力を返す関数(出力は latin1)。
export async function checkLfs(
  worktree: fspath.Abs,
  sha: string,
  git: (args: readonly string[], stdin?: string) => Promise<string>,
  signal?: AbortSignal,
): Promise<void> {
  const pointers = await readPointers(git);
  if (pointers.size === 0) return;
  const skipped: string[] = [];
  const wrong: Entry[] = [];
  const entries = (await git(["ls-tree", "-r", "-z", sha])).split("\0").flatMap((line): Entry[] => {
    // <モード> <種類> <object>\t<パス>
    const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/s.exec(line);
    if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) return [];
    // リンク(120000)は LFS にならない
    const pointer = m[1].startsWith("100") ? pointers.get(m[2]) : undefined;
    return [{ file: Buffer.from(m[3], "latin1").toString("utf8"), pointer }];
  });
  const at = (e: Entry) => path.join(worktree.toString(), e.file);
  for (const e of entries) {
    signal?.throwIfAborted();
    if (e.pointer === undefined) continue;
    if (/^ext-\d/m.test(e.pointer.text)) skipped.push(e.file);
    else if (!(await matches(at(e), e.pointer, signal))) wrong.push(e);
  }
  // 大文字と小文字などだけが違うパスは、区別しないファイルシステムでは同じ 1 つのファイルになり、どれか 1 つの中身だけが残る
  const failed: string[] = [];
  for (const e of wrong) {
    const same: Entry[] = [];
    for (const o of entries) {
      if (o !== e && equalFold(o.file.normalize("NFC"), e.file.normalize("NFC")) && (await sameFile(at(o), at(e))))
        same.push(o);
    }
    let ok = false;
    for (const o of same) ok ||= o.pointer !== undefined && (await matches(at(o), o.pointer, signal));
    if (ok) continue;
    // 重なる相手が LFS でなければ、残った中身がどちらのものかを比べられない
    if (same.some((o) => o.pointer === undefined)) skipped.push(e.file);
    else failed.push(e.file);
  }
  if (skipped.length > 0) {
    console.warn("中身を確かめられない LFS のファイルがあります", { sha, files: skipped.slice(0, 20) });
  }
  if (failed.length === 0) return;
  console.error("LFS のファイルの中身が、元にするコミットと違います", { sha, files: failed });
  const more = failed.length > 1 ? ` ほか ${failed.length - 1} 件` : "";
  throw new ConflictError(
    `LFS のファイルの中身が、元にするコミットと違います: ${quote(failed[0] ?? "")}${more}。リポジトリの本体で git lfs fsck を実行してから、やり直してください`,
  );
}

// readPointers は store の小さい blob のうち、LFS のポインタを object の名前から引けるようにして返す。
// store には元にするコミット 1 つ分しか無いので、全部を見てよい。
async function readPointers(git: (args: readonly string[], stdin?: string) => Promise<string>) {
  const listed = await git([
    "cat-file",
    "--batch-all-objects",
    "--unordered",
    "--batch-check=%(objectname) %(objecttype) %(objectsize)",
  ]);
  const small = listed.split("\n").flatMap((line) => {
    const [id = "", type, size] = line.split(" ");
    return type === "blob" && Number(size) < maxPointer ? [id] : [];
  });
  const found = new Map<string, Pointer>();
  if (small.length === 0) return found;
  const out = await git(["cat-file", "--batch"], small.map((id) => `${id}\n`).join(""));
  let at = 0;
  for (const id of small) {
    const eol = out.indexOf("\n", at);
    const size = Number(out.slice(at, eol).split(" ")[2]);
    const text = out.slice(eol + 1, eol + 1 + size);
    at = eol + 1 + size + 1;
    if (!/^version https?:\/\/[^\n]*(git-lfs|git-media|hawser)/.test(text)) continue;
    const oid = /^oid sha256:([0-9a-f]{64})\s*$/m.exec(text)?.[1];
    const bytes = /^size (\d+)\s*$/m.exec(text)?.[1];
    if (oid !== undefined && bytes !== undefined) found.set(id, { oid, size: Number(bytes), text });
  }
  return found;
}

// sameFile は、a と b が同じ 1 つのファイルかを返す。
async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([lstat(a, { bigint: true }), lstat(b, { bigint: true })]);
  return x.dev === y.dev && x.ino === y.ino;
}

// matches は、file の中身がポインタの指すものか、ポインタそのものかを返す。リンクはたどらず、大きさが合ったときだけ全部を読む。
async function matches(file: string, pointer: Pointer, signal?: AbortSignal): Promise<boolean> {
  // sparse-checkout で外したファイルは無い(書けなかったファイルは、先に別に確かめている)
  const st = await lstat(file).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  });
  if (st === undefined) return true;
  if (!st.isFile()) return false;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (st.size === pointer.size) {
      const hash = new Bun.CryptoHasher("sha256");
      const buf = new Uint8Array(1 << 20);
      for (;;) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(buf, 0, buf.length);
        if (bytesRead === 0) break;
        hash.update(buf.subarray(0, bytesRead));
      }
      if (hash.digest("hex") === pointer.oid) return true;
    }
    // 改行の変換を受けたポインタは、少し大きくなる
    if (st.size > maxPointer * 2) return false;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(maxPointer * 2), 0, maxPointer * 2, 0);
    return buffer.toString("latin1", 0, bytesRead).replaceAll("\r\n", "\n") === pointer.text.replaceAll("\r\n", "\n");
  } finally {
    await handle.close();
  }
}
