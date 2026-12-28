// 読ませない場所(リモート接続の鍵の置き場所)に触れる道具の呼び出しを拒否する、CLI に依存しないガード。
// 役割の範囲のガード(guard.ts)と違い、全部の道具を見る。
import { stat } from "node:fs/promises";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import { canon } from "../../domain/guard/pathstyle";
import { mentionsSecret, reasonSecret } from "../../domain/guard/secret";
import { toLower } from "../../domain/strings";
import { type GuardVerdict, reasonFailed, resolveRealPath } from "./guard";

const allow: GuardVerdict = { deny: false };
const deny: GuardVerdict = { deny: true, reason: reasonSecret };

// パスとみなす文字列の長さの上限(Linux の PATH_MAX)。長いものと改行を含むものは文とみなす。
const maxPath = 4096;

// checkSecrets は、道具の呼び出しが secrets(絶対パス)のどれかの中に触れるなら拒否を返す。
// コマンドは字面で見る(mentionsSecret)。パスはリンクを解き、同じフォルダの別の書き方(大文字と小文字、Windows の短い名前、
// macOS の /System/Volumes/Data)も見分ける。まだ無い場所でも判定できる。
// 知らない道具(利用者の MCP の道具など)は、入力の中の文字列をどれもパスとみなして確かめる。
// 何が起きても投げず、確かめられなければ拒否する(fail closed)。
export async function checkSecrets(
  secrets: readonly string[],
  home: string,
  toolName: string,
  input: unknown,
  cwd: string,
  signal?: AbortSignal,
): Promise<GuardVerdict> {
  try {
    const t = targetsOf(toolName, input, cwd);
    if (secrets.some((s) => t.commands.some((c) => mentionsSecret(c, s)))) return deny;
    if (t.paths.length === 0) return allow;
    const places = await Promise.all(secrets.map(placeOf));
    for (const raw of new Set(t.paths)) {
      signal?.throwIfAborted();
      const hit = await touches(absolute(expand(raw, home), cwd), secrets, places);
      if (hit === "inside" || (hit === "above" && t.recursive)) return deny;
    }
    return allow;
  } catch {
    return { deny: true, reason: reasonFailed };
  }
}

type Targets = {
  readonly commands: readonly string[];
  readonly paths: readonly string[];
  // 指したフォルダの下の中身を全部読む道具か。
  readonly recursive: boolean;
};

// targetsOf は道具の入力から、シェルのコマンドと、パスかもしれない文字列を取り出す。
function targetsOf(toolName: string, input: unknown, cwd: string): Targets {
  // アプリの中の道具はファイルを読まない。報告の文に場所の名前を書けるように見ない
  if (toolName.startsWith("mcp__tsumugi__")) return { commands: [], paths: [], recursive: false };
  const rec = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const text = (...keys: string[]) => keys.map((k) => rec[k]).filter((v) => typeof v === "string");
  switch (toolName) {
    case "Bash":
    case "PowerShell":
    case "Monitor":
      return { commands: text("command"), paths: [], recursive: false };
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      // 書く中身は見ない
      return { commands: [], paths: text("file_path", "notebook_path"), recursive: false };
    case "Grep": {
      const p = text("path");
      return { commands: [], paths: p.length > 0 ? p : [cwd], recursive: true };
    }
  }
  return {
    commands: text("command"),
    paths: strings(input).filter((s) => s !== "" && s.length <= maxPath && !/[\n\0]/.test(s)),
    recursive: false,
  };
}

// strings は JSON の値の中の文字列を全部返す。
function strings(v: unknown): string[] {
  const out: string[] = [];
  const todo = [v];
  while (todo.length > 0) {
    const x = todo.pop();
    if (typeof x === "string") out.push(x);
    else if (typeof x === "object" && x !== null) for (const y of Object.values(x)) todo.push(y);
  }
  return out;
}

// expand は ~ と file: の URL を展開し、区切りをそろえる(Windows では Git Bash の /c/... と \\?\C:\... も)。
function expand(raw: string, home: string): string {
  let p = raw;
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\/(?:localhost(?=\/))?/i, "");
    try {
      p = decodeURIComponent(p);
    } catch {
      // 壊れた % はそのまま見る
    }
    if (process.platform === "win32") p = p.replace(/^\/(?=[A-Za-z]:)/, "");
  }
  if (p === "~" || p.startsWith("~/") || (process.platform === "win32" && p.startsWith("~\\"))) p = home + p.slice(1);
  if (process.platform !== "win32") return p;
  return canon("windows", p).replace(/^\/\/[?.]\/(?=[A-Za-z]:)/, "");
}

// absolute は p を cwd からの絶対パスにする。.. はリンクを解いてからたどるので、たたまずにつなぐ。
// Windows の、今のドライブの根からのパス(/x)とドライブの相対(C:x)は、cwd のドライブから解く。
function absolute(p: string, cwd: string): string {
  if (fspath.isAbs(p)) return p;
  if (process.platform === "win32" && (p.startsWith("/") || /^[A-Za-z]:/.test(p))) return path.resolve(cwd, p);
  return `${cwd}/${p}`;
}

// 1 つのフォルダを、書き方によらずに見分ける値。取れなければ undefined。
type FolderID = string | undefined;

// Level は鍵の置き場所か、その上のフォルダ 1 つ。rest はそこから鍵の置き場所までの名前(置き場所そのものなら空)。
type Level = { readonly key: string; readonly id: FolderID; readonly rest: readonly string[] };
type Place = readonly Level[];

async function placeOf(secret: string): Promise<Place> {
  const real = await resolveRealPath(secret);
  if (real === "") throw new Error("鍵の置き場所をたどれません");
  return levels(real);
}

async function levels(real: string): Promise<Level[]> {
  const out: Level[] = [];
  const rest: string[] = [];
  for (let dir = real; ;) {
    out.push({ key: fold(dir), id: await folderID(dir), rest: [...rest] });
    const up = path.dirname(dir);
    if (up === dir) return out;
    rest.unshift(fold(path.basename(dir)));
    dir = up;
  }
}

// Windows は名前の末尾の . と空白を無視する。大文字と小文字を区別する fs でも、拒否する側に倒してそろえる。
function fold(p: string): string {
  return toLower(process.platform === "win32" ? p.replaceAll(/[. ]+(?=\\|$)/g, "") : p);
}

async function folderID(dir: string): Promise<FolderID> {
  try {
    const st = await stat(dir, { bigint: true });
    // 番号の無い fs では見分けられないので、名前だけで比べる
    return st.ino === 0n ? undefined : `${st.dev}:${st.ino}`;
  } catch {
    return undefined;
  }
}

// touches は p が鍵の置き場所の中(inside)か、その上のフォルダ(above)かを返す。どちらでもなければ none。
async function touches(
  p: string,
  secrets: readonly string[],
  places: readonly Place[],
): Promise<"inside" | "above" | "none"> {
  if (secrets.some((s) => mentionsSecret(p, s))) return "inside";
  // ネットワークのパスは名前だけで見る(確かめるだけで相手のサーバーにつなぎ、認証の情報を送ってしまうため)
  if (process.platform === "win32" && p.startsWith("//")) return "none";
  const real = await resolveRealPath(p);
  if (real === "") throw new Error("パスをたどれません");
  const at = await levels(real);
  const same = (a: Level, b: Level) => a.key === b.key || (a.id !== undefined && a.id === b.id);
  for (const place of places) {
    for (const s of place) {
      // at の rest は p までの名前。鍵の置き場所までの名前がその先頭にあれば、p は中にある
      if (at.some((a) => same(a, s) && s.rest.every((name, i) => a.rest[i] === name))) return "inside";
    }
  }
  const self = at[0];
  return self !== undefined && places.some((place) => place.some((s) => same(self, s))) ? "above" : "none";
}
