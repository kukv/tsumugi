// 道具の呼び出しが、守るフォルダ(別の PC とつなぐ鍵の置き場所)に触れるかの判定。
// ファイルシステムには触れない。実パスに解くのは呼び出し側。
import { dirPrefix } from "./parts";
import { canon, cleanSlash, isAbs, isRelative, key, type PathStyle } from "./pathstyle";

export const reasonSecret =
  "tsumugi: リモート接続の鍵の置き場所には触れません。探す範囲に含まれるときは、範囲を狭めてください。";

// path は解決する前のパス。covers なら、守るフォルダを含む親を指しても断る。
export type SecretTarget = { readonly path: string; readonly covers: boolean };

// これより長い文字列は、字面でたたんで短くならなければパスと見ない
const maxPathLength = 4096;

// 道具の入力から調べるパスを取り出す。undefined は「読めない」(拒否する)。
// Bash などはコマンドからパスを取り出さず、呼び出し側が mentionsSecret で見る。
// Windows の /tmp/x や C:x のような絶対でも相対でもない書き方は、cwd につながずに残して呼び出し側の解決に任せる。
export function secretTargets(
  tool: string,
  input: unknown,
  cwd: string,
  home: string,
  style: PathStyle,
): readonly SecretTarget[] | undefined {
  switch (tool) {
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return fileTargets(tool, input, cwd, home, style);
    case "Grep":
    case "Glob":
    case "LS":
      return searchTargets(tool, input, cwd, home, style);
    case "Bash":
    case "PowerShell":
    case "Monitor":
      return [];
    default:
      return stringTargets(input, cwd, home, style);
  }
}

// resolved と secret はどちらも実パス。
export function touchesSecret(resolved: string, covers: boolean, secret: string, style: PathStyle): boolean {
  const p = comparable(style, resolved);
  const s = comparable(style, secret);
  return p === s || p.startsWith(dirPrefix(s)) || (covers && s.startsWith(dirPrefix(p)));
}

// コマンドなどの文章に、守るフォルダの末尾 2 要素が現れるかを見る(ベストエフォート)。
export function mentionsSecret(text: string, secret: string, style: PathStyle): boolean {
  const needle = comparable(style, secret).split("/").slice(-2).join("/");
  const unquoted = text.replaceAll('"', "").replaceAll("'", "");
  // \ はシェルのエスケープかもしれず、区切りかもしれないので、両方の形で探す
  return ["", "/"].some((backslash) => {
    let t = unquoted.replaceAll("\\", backslash);
    while (t.includes("//") || t.includes("/./")) {
      t = t.replaceAll("//", "/").replaceAll("/./", "/");
    }
    // 直後に名前の続きがあれば、別の名前(remote.json など)とみなす
    return foldName(t)
      .split(needle)
      .slice(1)
      .some((rest) => !/^\.*[a-z0-9_-]/.test(rest));
  });
}

function fileTargets(
  tool: string,
  input: unknown,
  cwd: string,
  home: string,
  style: PathStyle,
): SecretTarget[] | undefined {
  // Read はあとの判定が無いので、file_path が無ければ読めないとする。書き込みの道具は、範囲の判定が断る
  if (!isObject(input) || (tool === "Read" && input["file_path"] === undefined)) {
    return undefined;
  }
  const targets: SecretTarget[] = [];
  for (const value of [input["file_path"], input["notebook_path"]]) {
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "string") {
      return undefined;
    }
    for (const form of trimForms(value)) {
      // 除いて空になった形は、開くファイルが無い
      if (form === "" && value !== "") {
        continue;
      }
      const path = expand(form, cwd, home, style);
      if (path === undefined) {
        return undefined;
      }
      targets.push({ path, covers: false });
    }
  }
  return targets;
}

function searchTargets(
  tool: string,
  input: unknown,
  cwd: string,
  home: string,
  style: PathStyle,
): SecretTarget[] | undefined {
  if (!isObject(input)) {
    return undefined;
  }
  const { path, pattern } = input;
  if (path !== undefined && typeof path !== "string") {
    return undefined;
  }
  const bases: string[] = [];
  for (const form of path === undefined ? [undefined] : trimForms(path)) {
    // 除いて空になった形は cwd を探す
    const base =
      form === undefined || (form === "" && path !== "") ? canon(style, cwd) : expand(form, cwd, home, style);
    if (base === undefined) {
      return undefined;
    }
    bases.push(base);
  }
  const targets: SecretTarget[] = bases.map((base) => ({ path: base, covers: true }));
  // Grep の pattern は中身を探す正規表現なので、パスと見ない
  if (tool !== "Glob" || pattern === undefined) {
    return targets;
  }
  if (typeof pattern !== "string") {
    return undefined;
  }
  for (const form of trimForms(pattern)) {
    // C:* のようなドライブの相対は、どこを探すか分からない
    if (style === "windows" && /^[A-Za-z]:(?![/\\])/.test(form)) {
      return undefined;
    }
    const folder = globFolder(canon(style, fromCygdrive(style, form)));
    if (folder === undefined) {
      return undefined;
    }
    if (folder === "") {
      continue;
    }
    for (const base of bases) {
      const added = expand(folder, base, home, style);
      if (added === undefined) {
        return undefined;
      }
      targets.push({ path: added, covers: true });
    }
  }
  return targets;
}

// Glob の pattern のうち、最初の記号より手前のフォルダを返す。記号が無ければ全体。
// \ と括弧は、エスケープや extglob で名前を変えるので記号とみなす。
// 記号より後ろに .. の要素があると、どこを探すか分からないので undefined。
function globFolder(pattern: string): string | undefined {
  const at = pattern.search(/[*?[{()\\]/);
  if (at < 0) {
    return pattern;
  }
  if (/(^|[/{,])\.\.(?=$|[/},])/.test(pattern.slice(at))) {
    return undefined;
  }
  const head = pattern.slice(0, pattern.lastIndexOf("/", at) + 1);
  // 根(/ と C:/)の / は残す
  return /^([A-Za-z]:)?\/$/.test(head) ? head : head.replace(/\/$/, "");
}

// 入力の形を知らない道具は、入れ子の中の文字列とキー名を 1 つずつパスとみなす。
function stringTargets(input: unknown, cwd: string, home: string, style: PathStyle): SecretTarget[] {
  if (typeof input === "string") {
    return trimForms(input).flatMap((s) => stringTarget(s, cwd, home, style));
  }
  if (Array.isArray(input)) {
    return input.flatMap((v) => stringTargets(v, cwd, home, style));
  }
  return isObject(input) ? Object.entries(input).flatMap((e) => stringTargets(e, cwd, home, style)) : [];
}

function stringTarget(input: string, cwd: string, home: string, style: PathStyle): SecretTarget[] {
  if (input === "") {
    return [];
  }
  const p = fromCygdrive(style, fromFileUrl(input, style));
  // \\?\C:\ などの前置きは、たたむと形が崩れるので先に除く
  const c = canon(style, p);
  const bare = stripDevicePrefix(style, c);
  // 根そのものは、区切りの文字などとしてよく現れるので飛ばす
  if (/^(\/+|[A-Za-z]:\/*)$/.test(bare)) {
    return [];
  }
  // 改行や NUL があっても、.. で打ち消せるので全体を 1 つのパスとする
  const forms = [expand(bare === c ? p : bare, cwd, home, style)];
  // ~ を展開しない道具は cwd の下の名前として開くので、つないだだけの形も調べる
  if (c.startsWith("~")) {
    forms.push(dirPrefix(canon(style, cwd)) + c);
  }
  return forms.flatMap((form) => {
    if (form === undefined) {
      return [];
    }
    // 長いものは、展開したあとで / の重なりや . と .. をたたんで縮める
    if (p.length <= maxPathLength) {
      return [{ path: form, covers: true }];
    }
    const short = shorten(style, form);
    return short.length > maxPathLength ? [] : [{ path: short, covers: true }];
  });
}

// cleanSlash は先頭の // を 1 つにするので、Windows の共有名の // は残す。
function shorten(style: PathStyle, p: string): string {
  const s = cleanSlash(p);
  return style === "windows" && p.startsWith("//") ? `/${s}` : s;
}

// 道具が前後の空白を除いて開くことがあるので、書かれたままの形と、除いた形(違うときだけ)を返す。
// 空白で始まる本当の名前もあるので、両方を調べる。
function trimForms(s: string): string[] {
  const t = s.trim();
  return t === s ? [s] : [s, t];
}

// Windows の Cygwin の /cygdrive/c/ を C:/ にする。ほかの判定の canon は変えず、鍵の判定だけで使う。
function fromCygdrive(style: PathStyle, p: string): string {
  return style === "windows"
    ? p.replace(/^\/cygdrive\/([a-z])(?=$|[/\\])\/?/i, (_, drive: string) => `${drive.toUpperCase()}:/`)
    : p;
}

// file:// と file:/ の URL をパスにする。それ以外はそのまま返す。
function fromFileUrl(s: string, style: PathStyle): string {
  const prefix = /^file:(\/\/(localhost(?=\/))?|(?=\/))/i.exec(s);
  if (prefix === null) {
    return s;
  }
  // % の並びが壊れていても、解ける %XX の並びは解く
  const p = s.slice(prefix[0].length).replace(/(%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  // file:///C:/x の先頭の / を除く
  return style === "windows" && /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
}

// ~ を home に直し、相対パスは base からつなぐ。.. はたたまない(リンクの先でたどるため)。
// ~user は展開できないので undefined。
function expand(p: string, base: string, home: string, style: PathStyle): string | undefined {
  const c = canon(style, fromCygdrive(style, p));
  if (c === "~") {
    return canon(style, home);
  }
  if (c.startsWith("~/")) {
    return dirPrefix(canon(style, home)) + c.slice(2);
  }
  if (c.startsWith("~")) {
    return undefined;
  }
  return !isAbs(style, c) && isRelative(style, c) ? dirPrefix(canon(style, base)) + c : c;
}

// 比べるための形。OS を問わず大文字と小文字を区別しない(多く断る側に倒す)。
function comparable(style: PathStyle, p: string): string {
  let c = stripDevicePrefix(style, canon(style, p));
  if (style === "windows") {
    // Windows は要素の末尾の . と空白、: から後ろ(代替ストリーム)を除いた名前を開く
    c = c
      .split("/")
      .map((name, i) => {
        if (name === "." || name === ".." || (i === 0 && /^[A-Za-z]:$/.test(name))) {
          return name;
        }
        return name.replace(/:.*$/, "").replace(/[. ]+$/, "");
      })
      .join("/");
  }
  return foldName(key(style, c));
}

// Windows の \\?\C:\ と \\.\C:\ を C:\ にする。p は canon した形。
function stripDevicePrefix(style: PathStyle, p: string): string {
  return style === "windows" ? p.replace(/^\/\/[?.]\/(?=[A-Za-z]:)/, "") : p;
}

// ファイルシステムが同じ名前とみなす書き方(大文字と小文字、合成と分解、ſ などの別字)をそろえる。
function foldName(s: string): string {
  return s.normalize("NFD").toUpperCase().toLowerCase();
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
