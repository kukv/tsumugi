// worktree を展開するときに読む object の置き場。
// 本体の .git/objects はエージェントが書けるので、元にするコミット 1 つ分だけを、エージェントの書けない tsumugi の置き場に写し、
// 展開はそこだけを読む。git は受け取った中身から SHA を計算し直して object に名前を付けるので、写しが中身の確かめを兼ねる。
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { trimSpace } from "../../domain/strings";
import type { RunResult } from "../proc/proc";
import { configEnv } from "./hostplace";

// 置き場のフォルダの名前の頭。
const prefix = "base-";
// 落ちたあとに残った置き場を消すまでの時間。別に動いている tsumugi が使っているものを消さないように長くする。
const leftover = 24 * 60 * 60 * 1000;
// 置き場で元にするコミットを指す ref。
const baseRef = "refs/heads/base";

// noSpace は、e が空き容量の不足によるものなら、直し方の分かるエラーにする。違えば undefined。
export function noSpace(e: unknown): ConflictError | undefined {
  if (!/no space left on device|disk quota exceeded/i.test(errorText(e))) return undefined;
  return new ConflictError("空き容量が足りないため、worktree を作れません。空きを増やしてから、やり直してください", {
    cause: e,
  });
}

// withStore は dir の下に空の置き場を作って fn を流し、終わったら消す。
export async function withStore<T>(dir: fspath.Abs, fn: (store: string) => Promise<T>): Promise<T> {
  await mkdir(dir.toString(), { recursive: true });
  const store = await mkdtemp(path.join(dir.toString(), prefix));
  try {
    return await fn(store);
  } finally {
    await rm(store, { recursive: true, force: true }).catch((e: unknown) => {
      console.warn("展開に使った置き場を消せません", { store, err: errorText(e) });
    });
  }
}

// sweep は、アプリが落ちて残った古い置き場を消す。
export async function sweep(dir: fspath.Abs): Promise<void> {
  for (const n of await readdir(dir.toString()).catch(() => [])) {
    const store = path.join(dir.toString(), n);
    if (!n.startsWith(prefix) || Date.now() - (await stat(store)).mtimeMs < leftover) continue;
    await rm(store, { recursive: true, force: true });
  }
}

// fill は、本体 repo から sha のコミット 1 つ分だけを store に写し、写したものが sha そのものであることを確かめる。
// git は store だけを書ける包みで流す関数。写す元の git には、足りない分を origin から取らせない。その git には
// off(フックを止める設定)が届かないため(環境変数の設定は、git が別のリポの git を起こすときに消す)。
// store は --git-dir で渡す。-C では、利用者の safe.bareRepository=explicit で断られる。
export async function fill(
  store: string,
  repo: fspath.Abs,
  sha: string,
  off: readonly [string, string][],
  git: (env: Readonly<Record<string, string>>, args: readonly string[]) => Promise<RunResult>,
): Promise<void> {
  const env = { LC_ALL: "C", GIT_NO_LAZY_FETCH: "1", ...configEnv(off) };
  const step = async (...args: string[]) => {
    const r = await git(env, args);
    if (r.code === 0) return r.stdout;
    console.error("元にするコミットを写せません", { sha, args, code: r.code, stderr: r.stderr });
    throw noSpace(r.stderr) ?? unverified();
  };
  const format = sha.length === 64 ? "sha256" : "sha1";
  await step("init", "--quiet", "--bare", "--template=", `--object-format=${format}`, store);
  const at = `--git-dir=${store}`;
  // 送り手は版 2 でないと SHA の名指しに答えない。手元のパスからの取得は、利用者の設定で止めてあっても通す
  const allow = ["-c", "protocol.version=2", "-c", "protocol.file.allow=always"];
  const keep = ["--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance"];
  const from = [repo.toString(), `${sha}:${baseRef}`];
  await step(at, ...allow, "fetch", "--quiet", "--depth=1", ...keep, ...from);
  const got = trimSpace(await step(at, "rev-parse", "--verify", `${baseRef}^{commit}`));
  if (got !== sha) {
    console.error("写したコミットが、origin に聞いたものと違います", { sha, got });
    throw unverified();
  }
}

export function unverified(): ConflictError {
  return new ConflictError("元にするコミットの内容を確かめられません");
}
