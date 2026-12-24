// パスの書き方(Go の internal/domain/guard/pathstyle.go に当たる)。
// node:path は使わない。動いている OS に関わらず、Windows と Unix の両方の書き方を文字列の処理だけで扱う
// (Go も path/filepath ではなく、OS に依らない path と strings で書いている)。
import { equalFold } from "../equalfold";

// パスの書き方。動いている OS ではなく、worktree のパスの形で決める(Mac 上のテストで Windows の書き方を確かめるため)。
// 保存しないので parseXxx は置かない。
export type PathStyle = "unix" | "windows";

// / で区切り、大文字と小文字を区別する書き方。
export const styleUnix: PathStyle = "unix";
// \ と / を同じに扱い、大文字と小文字を区別しない書き方。Git Bash の /c/... は C:/... とみなす。
export const styleWindows: PathStyle = "windows";

// Windows の書き方かを返す。
export function isWindows(s: PathStyle): boolean {
  return s === styleWindows;
}

// worktree がドライブ文字(C:\、C:/)か UNC(\\)で始まれば Windows の書き方、それ以外は Unix の書き方を返す。
export function styleOf(worktree: string): PathStyle {
  if (
    worktree.startsWith("\\\\") ||
    (hasDrive(worktree) && worktree.length > 2 && (worktree[2] === "\\" || worktree[2] === "/"))
  ) {
    return styleWindows;
  }
  return styleUnix;
}

// 区切りをそろえた形を返す。Windows: \ を / にし、先頭の /c/ か /c だけを C:/ にする。
// Git Bash の書き方かは置き換える前の字面で見る(\c\... は今のドライブの根からのパスで、C:/... ではない)。
// .. はたたまない(resolve がリンクの先で .. をたどるため)。Unix: そのまま。
export function canon(s: PathStyle, p: string): string {
  if (!isWindows(s)) {
    return p;
  }
  const gitBash =
    p.length >= 2 && p[0] === "/" && isLetter(p.charCodeAt(1)) && (p.length === 2 || p[2] === "/" || p[2] === "\\");
  p = p.replaceAll("\\", "/");
  if (gitBash) {
    let rest = "";
    if (p.length > 3) {
      rest = p.slice(3);
    }
    return p.slice(1, 2).toUpperCase() + ":/" + rest;
  }
  return p;
}

// 比べるための形を返す。canon して、連続する / をたたみ、path.Clean し、Windows なら ASCII の A-Z だけを小文字にする
// (strings.ToLower は U+212A などの ASCII でない文字も k などにしてしまい、NTFS の比べ方と食い違うため)。
// ドライブの根は X: 相対と区別するため x:/ にする。
export function key(s: PathStyle, p: string): string {
  let c = canon(s, p);
  while (c.includes("//")) {
    c = c.replaceAll("//", "/");
  }
  c = cleanSlash(c);
  if (!isWindows(s)) {
    return c;
  }
  if (c.length === 2 && hasDrive(c)) {
    c += "/";
  }
  return asciiLower(c);
}

// A-Z だけを a-z にする。
function asciiLower(s: string): string {
  let out = "";
  for (const r of s) {
    out += "A" <= r && r <= "Z" ? String.fromCharCode(r.charCodeAt(0) + 32) : r;
  }
  return out;
}

// p が絶対パスかを返す。Windows: canon したものが X:/ か // で始まる。Unix: / で始まる。
export function isAbs(s: PathStyle, p: string): boolean {
  if (!isWindows(s)) {
    return p.startsWith("/");
  }
  const c = canon(s, p);
  return c.startsWith("//") || (hasDrive(c) && c.length > 2 && c[2] === "/");
}

// p が Cwd につないでよい相対パスかを返す。
// Windows では、/ で始まって絶対でないもの(/tmp/x、\Users\...)と、ドライブの相対(C:x)は相対とみなさない(分からない書き方として通さない)。
export function isRelative(s: PathStyle, p: string): boolean {
  if (!isWindows(s)) {
    return !p.startsWith("/");
  }
  const c = canon(s, p);
  return !c.startsWith("/") && !hasDrive(c);
}

// コマンドの語が git を指すかを返す。Windows では最後の要素(/ と \ で区切る)から .exe を除き、大文字と小文字を区別しない。
export function isGit(s: PathStyle, word: string): boolean {
  if (!isWindows(s)) {
    return baseSlash(word) === "git";
  }
  let base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  if (base.length > 4 && equalFold(base.slice(base.length - 4), ".exe")) {
    base = base.slice(0, base.length - 4);
  }
  return equalFold(base, "git");
}

// Bash のコマンドの写しを、foldKey の形のパスを探せる形にする。
// Windows: \ を / に、連続する / をたたみ、小文字にする。Unix: そのまま。
export function foldCommand(s: PathStyle, command: string): string {
  if (!isWindows(s)) {
    return command;
  }
  command = command.replaceAll("\\", "/");
  while (command.includes("//")) {
    command = command.replaceAll("//", "/");
  }
  return unicodeLower(command);
}

// key を、foldCommand と同じ小文字のそろえ方(Unicode 全体の strings.ToLower)にしたもの。
// Bash のコマンドの写しの中でパスを探すときに、両側のそろえ方を合わせるために使う。Unix: key のまま。
export function foldKey(s: PathStyle, p: string): string {
  if (!isWindows(s)) {
    return key(s, p);
  }
  return unicodeLower(key(s, p));
}

// key の形のディレクトリの前置き(c:/users/me/t/)を、コマンドの中で探す書き方の一覧にする。
// Windows のドライブ文字のものは、Git Bash の書き方(/c/users/me/t/)も加える。
export function spellings(s: PathStyle, prefix: string): readonly string[] {
  if (!isWindows(s) || !hasDrive(prefix)) {
    return [prefix];
  }
  return [prefix, "/" + prefix.slice(0, 1) + prefix.slice(2)];
}

function hasDrive(p: string): boolean {
  return p.length >= 2 && isLetter(p.charCodeAt(0)) && p[1] === ":";
}

function isLetter(b: number): boolean {
  return (0x61 <= b && b <= 0x7a) || (0x41 <= b && b <= 0x5a);
}

// Go の strings.ToLower に合わせて、1 文字ずつ小文字にする(Go の unicode.ToLower は単純な対応で 1 文字を 1 文字にする)。
// 文字列ごとの toLowerCase は、語末の Σ を ς にするなど前後の文字を見るので使わない。
// İ(U+0130)だけは JS が i と U+0307 の 2 文字にするので、Go と同じ i にする。
function unicodeLower(s: string): string {
  let out = "";
  for (const r of s) {
    out += r === "\u0130" ? "i" : r.toLowerCase();
  }
  return out;
}

// Go の path.Clean(/ で区切る書き方。OS に依らない)を 1 行ずつ移したもの。
// 最短の同じパスを返す: / の重なりを 1 つにし、. を除き、.. を手前の要素とたたみ、根の直後の .. を除く。
// 結果が空なら "." を返す。
function cleanSlash(path: string): string {
  if (path === "") {
    return ".";
  }
  const rooted = path[0] === "/";
  const n = path.length;
  // 読み込みの位置 r と、書き込んだ結果 out。dotdot は .. で戻れる位置の下限
  let out = "";
  let r = 0;
  let dotdot = 0;
  if (rooted) {
    out = "/";
    r = 1;
    dotdot = 1;
  }
  while (r < n) {
    if (path[r] === "/") {
      // 空の要素
      r++;
    } else if (path[r] === "." && (r + 1 === n || path[r + 1] === "/")) {
      // . の要素
      r++;
    } else if (path[r] === "." && path[r + 1] === "." && (r + 2 === n || path[r + 2] === "/")) {
      // .. の要素: 最後の / までを除く
      r += 2;
      if (out.length > dotdot) {
        // 戻れる
        let w = out.length - 1;
        while (w > dotdot && out[w] !== "/") {
          w--;
        }
        out = out.slice(0, w);
      } else if (!rooted) {
        // 戻れないので .. を残す
        if (out.length > 0) {
          out += "/";
        }
        out += "..";
        dotdot = out.length;
      }
    } else {
      // ふつうの要素: 要素の前に / を足し、要素を写す
      if ((rooted && out.length !== 1) || (!rooted && out.length !== 0)) {
        out += "/";
      }
      for (; r < n && path[r] !== "/"; r++) {
        out += path[r];
      }
    }
  }
  if (out === "") {
    return ".";
  }
  return out;
}

// Go の path.Base(/ で区切る書き方。OS に依らない)を移したもの。
function baseSlash(path: string): string {
  if (path === "") {
    return ".";
  }
  // 末尾の / を除く
  while (path.length > 0 && path[path.length - 1] === "/") {
    path = path.slice(0, -1);
  }
  // 最後の要素を取り出す
  const i = path.lastIndexOf("/");
  if (i >= 0) {
    path = path.slice(i + 1);
  }
  // 全部 / だったときは / にする
  if (path === "") {
    return "/";
  }
  return path;
}
