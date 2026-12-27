// ワークスペースのディレクトリ(<ワークスペースの置き場所>/<名前>)を扱う infra。
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type * as appsettings from "../../app/settings/dirs";
import type * as apptask from "../../app/task/service";
import type * as appworkspace from "../../app/workspace/service";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import * as repo from "../../domain/repo/repo";
import { compare } from "../../domain/strings";
import * as policy from "../../domain/workspace/policy";
import * as workspace from "../../domain/workspace/workspace";
import { message } from "../proc/proc";

// Dirs は、引数で渡す置き場所の直下をワークスペースとして扱う。
export class Dirs implements appsettings.Dirs, appworkspace.Dirs, apptask.Dirs {
  // scan は root 直下の各ディレクトリをワークスペースとして返す。root が無ければ空。
  // 中のシンボリックリンクの実パスが、repoRoots のどれかの実パスの下にあれば、そのリポジトリを repos に入れる。
  // .git(ディレクトリでもファイルでも)を持つディレクトリはリポジトリなので、ワークスペースにしない。
  // 無い置き場所は飛ばす。中を読めないディレクトリは、ログに残して飛ばす(1 つのために起動を止めない)。
  async scan(root: fspath.Abs, repoRoots: readonly fspath.Abs[], signal?: AbortSignal): Promise<workspace.Workspace[]> {
    signal?.throwIfAborted();
    const workspaces: workspace.Workspace[] = [];
    let entries: Dirent[];
    try {
      entries = await readDir(root.toString());
    } catch (e) {
      if (notExist(e)) return workspaces;
      throw wrap("read workspaces root", e);
    }
    const reals: string[] = [];
    for (const r of repoRoots) {
      signal?.throwIfAborted();
      try {
        reals.push(await realpath(r.toString()));
      } catch (e) {
        if (notExist(e)) continue;
        throw wrap(`resolve repo root ${r.toString()}`, e);
      }
    }
    for (const e of entries) {
      signal?.throwIfAborted();
      if (!e.isDirectory()) continue;
      let name: workspace.Name;
      try {
        name = workspace.newName(e.name);
      } catch {
        continue;
      }
      const dir = root.join(e.name);
      if (await lstatOk(path.join(dir.toString(), ".git"))) continue;
      let repos: repo.Path[];
      try {
        repos = await scanRepos(dir, reals, signal);
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        console.warn("ワークスペースのディレクトリを読めないので飛ばします", {
          dir: dir.toString(),
          err: message(err),
        });
        continue;
      }
      workspaces.push(workspace.open(name, dir, repos));
    }
    return workspaces;
  }

  // create は root の下にワークスペースのディレクトリを作る。すでにあれば ConflictError を投げる。
  async create(root: fspath.Abs, name: workspace.Name, signal?: AbortSignal): Promise<fspath.Abs> {
    signal?.throwIfAborted();
    try {
      await mkdir(root.toString(), { recursive: true, mode: 0o750 });
    } catch (e) {
      throw wrap("create workspaces root", e);
    }
    signal?.throwIfAborted();
    const dir = root.join(name.toString());
    try {
      await mkdir(dir.toString(), { mode: 0o750 });
    } catch (e) {
      if (code(e) === "EEXIST") {
        throw new ConflictError(`同じ名前のワークスペースのディレクトリがすでにあります: ${dir.toString()}`);
      }
      throw wrap("create workspace dir", e);
    }
    return dir;
  }

  async exists(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    try {
      await stat(dir.toString());
      return true;
    } catch (e) {
      if (notExist(e)) return false;
      throw wrap(`stat ${dir.toString()}`, e);
    }
  }

  async removeAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    try {
      // 無くてもエラーにせず、リンクはたどらずにリンクだけを消す
      await rm(dir.toString(), { recursive: true, force: true });
    } catch (e) {
      throw wrap(`remove ${dir.toString()}`, e);
    }
  }

  async mkdirAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    try {
      await mkdir(dir.toString(), { recursive: true, mode: 0o750 });
    } catch (e) {
      throw wrap(`mkdir ${dir.toString()}`, e);
    }
  }

  // removeIfOnlyLinks は dir の中が、シンボリックリンクと空の tasks/ と方針ファイル(ふつうのファイルのとき)だけのときに dir を消して true を返す。
  // ふつうのファイルや中身のある tasks/ などがあれば、何も消さずに false を返す。dir が無ければ true。
  // リンクはリンクだけを消し、行き先はたどらない。dir そのものがリンクなら、中を見ずに false を返す。
  async removeIfOnlyLinks(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    try {
      if ((await lstat(dir.toString())).isSymbolicLink()) return false;
    } catch (e) {
      if (notExist(e)) return true;
      throw wrap(`lstat ${dir.toString()}`, e);
    }
    let entries: Dirent[];
    try {
      entries = await readDir(dir.toString());
    } catch (e) {
      throw wrap(`read ${dir.toString()}`, e);
    }
    // 先に全部を調べ、消してよいと分かってから消す。
    const toRemove: string[] = [];
    for (const e of entries) {
      signal?.throwIfAborted();
      const p = path.join(dir.toString(), e.name);
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(p);
      } catch (err) {
        throw wrap(`lstat ${p}`, err);
      }
      // Windows ではジャンクションもリンクとして扱う。消すのはリンク自身だけで、行き先はたどらない。
      if (info.isSymbolicLink()) {
        toRemove.push(p);
      } else if (info.isDirectory() && e.name === "tasks") {
        let inner: Dirent[];
        try {
          inner = await readDir(p);
        } catch (err) {
          throw wrap(`read ${p}`, err);
        }
        if (inner.length > 0) return false;
        toRemove.push(p);
      } else if (info.isFile() && e.name === policy.fileName) {
        toRemove.push(p);
      } else {
        return false;
      }
    }
    toRemove.push(dir.toString());
    signal?.throwIfAborted();
    for (const p of toRemove) {
      try {
        await remove(p);
      } catch (e) {
        throw wrap(`remove ${p}`, e);
      }
    }
    return true;
  }

  // readPolicy は dir の直下の方針ファイルを UTF-8 で読む。無ければ { ok: false }。ほかの失敗(フォルダだったなど)は投げる。
  async readPolicy(dir: fspath.Abs, signal?: AbortSignal): Promise<Maybe<string>> {
    signal?.throwIfAborted();
    const p = dir.join(policy.fileName).toString();
    try {
      return { ok: true, value: await readFile(p, { encoding: "utf8", signal }) };
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (notExist(e)) return { ok: false };
      throw wrap(`read ${p}`, e);
    }
  }

  // ensurePolicy は dir の直下の方針ファイルが無ければ template を書き、そのパスを返す。
  // もうあれば書かずにパスを返す。あるかを確かめてから書くあいだに置かれても上書きしないよう、wx で開く。
  // 利用者が手を打てるよう、dir が無いときと、方針ファイルがふつうのファイルでない(リンクはたどって見る。
  // フォルダ・行き先の無いリンク・読めないものも含む)ときは ConflictError で包む。
  // Windows の wx は行き先の無いリンクをたどって行き先を作るので、先に lstat で何かあるかを見て、あれば書かない。
  async ensurePolicy(dir: fspath.Abs, template: string, signal?: AbortSignal): Promise<fspath.Abs> {
    signal?.throwIfAborted();
    const p = dir.join(policy.fileName);
    if (!(await lstatOk(p.toString()))) {
      try {
        await writeFile(p.toString(), template, { encoding: "utf8", flag: "wx", mode: 0o600 });
        return p;
      } catch (e) {
        if (code(e) === "ENOENT") throw new ConflictError(policyNoDir, { cause: e });
        if (code(e) !== "EEXIST") throw wrap(`write ${p.toString()}`, e);
      }
    }
    signal?.throwIfAborted();
    let file = false;
    try {
      file = (await stat(p.toString())).isFile();
    } catch (e) {
      throw new ConflictError(policyNotFile, { cause: e });
    }
    if (!file) throw new ConflictError(policyNotFile);
    return p;
  }

  // loadPolicy は編集する方針ファイルを読む。無ければ { ok: false }。
  // UTF-8 でないものを読み替えて保存すると中身が壊れるので、ConflictError で断る。BOM は残す。
  async loadPolicy(dir: fspath.Abs, signal?: AbortSignal): Promise<Maybe<string>> {
    signal?.throwIfAborted();
    const p = dir.join(policy.fileName).toString();
    if (!(await lstatOk(p))) {
      if (!(await lstatOk(dir.toString()))) throw new ConflictError(policyNoDir);
      return { ok: false };
    }
    let file = false;
    try {
      file = (await stat(p)).isFile();
    } catch (e) {
      throw new ConflictError(policyNotFile, { cause: e });
    }
    if (!file) throw new ConflictError(policyNotFile);
    let data: Uint8Array;
    try {
      data = await readFile(p, { signal });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw wrap(`read ${p}`, e);
    }
    try {
      return { ok: true, value: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data) };
    } catch (e) {
      throw new ConflictError(policyNotUtf8, { cause: e });
    }
  }

  // savePolicy は方針ファイルを text にする。無ければ作る。
  // リンクとファイルの権限を保つよう、置き換えずに上書きする。書きかけで止めないよう、signal は書く前にだけ見る。
  async savePolicy(dir: fspath.Abs, text: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const p = dir.join(policy.fileName).toString();
    try {
      await writeFile(p, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) {
      if (notExist(e)) throw new ConflictError(policyNoDir, { cause: e });
      if (code(e) === "EACCES" || code(e) === "EPERM") throw new ConflictError(policyNoPermission, { cause: e });
      throw wrap(`write ${p}`, e);
    }
  }

  // ensureDir は dir を無ければ作る。作れないときは、理由を画面に出せるよう ConflictError で包む。
  async ensureDir(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    try {
      await mkdir(dir.toString(), { recursive: true, mode: 0o750 });
    } catch (e) {
      throw new ConflictError(`ディレクトリを作成できません: ${message(e)}`, { cause: e });
    }
  }
}

// 方針ファイルを用意・編集できないときの理由。
const policyNoDir = "方針ファイルを書けません: ワークスペースのフォルダがありません";
const policyNotFile = `方針ファイルを開けません: ${policy.fileName} がファイルではありません`;
const policyNotUtf8 = `方針ファイルを開けません: ${policy.fileName} の文字コードが UTF-8 ではありません`;
const policyNoPermission = "方針ファイルを書けません: 書き込みの権限がありません";

async function scanRepos(dir: fspath.Abs, repoRoots: readonly string[], signal?: AbortSignal): Promise<repo.Path[]> {
  let entries: Dirent[];
  try {
    entries = await readDir(dir.toString());
  } catch (e) {
    throw wrap(`read workspace ${dir.toString()}`, e);
  }
  const repos: repo.Path[] = [];
  for (const e of entries) {
    signal?.throwIfAborted();
    // Windows ではジャンクションもリンクとして扱う。
    if (!e.isSymbolicLink()) continue;
    let realPath: string;
    try {
      realPath = await realpath(path.join(dir.toString(), e.name));
    } catch {
      continue; // リンク切れは無視する
    }
    if (!repoRoots.some((root) => under(root, realPath))) continue;
    try {
      repos.push(repo.newPath(realPath));
    } catch {
      // リポジトリのパスにできないものは入れない
    }
  }
  return repos;
}

// under は p が root そのものではなく、root の下にあるかを返す。
function under(root: string, p: string): boolean {
  const r = fspath.newAbs(root).rel(fspath.newAbs(p));
  return r.ok && r.value !== "." && r.value !== ".." && !r.value.startsWith(".." + path.sep);
}

// 名前の順に並べて返す。
async function readDir(dir: string): Promise<Dirent[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.sort((a, b) => compare(a.name, b.name));
}

// ファイルとリンクは unlink、空のディレクトリは rmdir で消す。
async function remove(p: string): Promise<void> {
  try {
    await unlink(p);
    return;
  } catch (e) {
    try {
      await rmdir(p);
      return;
    } catch (e1) {
      // ディレクトリでなかったときは unlink の失敗を返す
      throw code(e1) === "ENOTDIR" ? e : e1;
    }
  }
}

// lstat が成功するか。
async function lstatOk(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

function code(e: unknown): unknown {
  return (e as { code?: unknown } | undefined)?.code;
}

// 無いことによる失敗か。
function notExist(e: unknown): boolean {
  return code(e) === "ENOENT";
}

// 素の Error に前置きを付け、元のエラーを cause で持つ。
function wrap(prefix: string, e: unknown): Error {
  return new Error(`${prefix}: ${message(e)}`, { cause: e });
}
