// タスクのほかの worktree を指す Bash のコマンドを、読むだけのものに限る判定。
// リード(lead.ts の decideLead がシニアの worktree に)とシニア(guard.ts の decide がタスクのほかの worktree に)が共に使う。
import { toLower } from "../strings";
import {
  commandStart,
  dirPrefix,
  fields,
  gitValueOptions,
  isAssignment,
  pathTerminators,
  replaceSeparators,
} from "./parts";
import { foldCommand, foldKey, isAbs, isGit, isRelative, isWindows, type PathStyle, spellings } from "./pathstyle";

// Bash のコマンドを区切った 1 つの部分。dir は相対パスを解く基準のディレクトリ(cd のあと)、at は git の -C をたどった先。
// どちらも foldKey の形。
export type Part = {
  readonly seg: string;
  readonly words: readonly string[];
  readonly dir: string;
  readonly at: string;
};

type Worktree = { readonly key: string; readonly name: string };

// splitParts はコマンドを区切った部分の列を返す。基準のディレクトリは cwd から始め、cd で後ろの部分の基準を変える
// (サブシェルの中の cd も後ろへ持ち越す。拒否する側に倒れる)。cwd が分からなければ taskDir から始める。
// 語の並びは元のコマンドで見る(foldCommand は Windows で -C を -c にしてしまう)。パスは片ごとにそろえる。
export function splitParts(command: string, cwd: string, taskDir: string, style: PathStyle): Part[] {
  const taskKey = foldKey(style, taskDir);
  let dir = resolveWord(style, cwd, taskKey);
  if (dir === "") {
    dir = taskKey;
  }
  const parts: Part[] = [];
  for (const seg of replaceSeparators(stripHarmlessRedirects(command)).split("\n")) {
    const words = fields(seg);
    parts.push({ seg, words, dir, at: gitDir(words, style, dir) });
    dir = cdTarget(words, style, dir, taskKey);
  }
  return parts;
}

// firstWrite は、部分のうち targets(worktree の絶対パス)のどれかを指し、読むだけでない(> で書くものも含む)最初のものの位置を返す。
// 無ければ -1。大文字と小文字は区別せずに比べる。
// 環境変数を置くコマンドなら、置いた値は後ろのどの部分の git の -C の先からも解かれうるので、
// すべての部分のすべての語を値とみなし、基準のディレクトリとどの -C の先からも解く。
// そのうえで targets を指す部分があれば、全体を拒否するよう 0 を返す(置いた値が後ろの git を動かしうる)。
export function firstWrite(parts: readonly Part[], style: PathStyle, targets: readonly string[]): number {
  if (targets.length === 0) {
    return -1;
  }
  const ws: Worktree[] = targets.map((d) => ({ key: foldKey(style, d), name: lastElement(style, foldKey(style, d)) }));
  return firstWriting(parts, style, (folded, words, dir, valueBases, allValues) =>
    pointsAt(folded, words, style, dir, ws, valueBases, allValues),
  );
}

// firstWriteUnder は、部分のうち root(タスクのディレクトリ)の下で、excludes(自分とほかの worktree)のどれの下でもない場所を指し、
// 読むだけでない最初のものの位置を返す。無ければ -1。環境変数の扱いと読むだけかの決まりは firstWrite と同じ。
// root を含むディレクトリ(.. で出た先など)を指す語も、root の下を指すとみなす。
export function firstWriteUnder(
  parts: readonly Part[],
  style: PathStyle,
  root: string,
  excludes: readonly string[],
): number {
  const rootKey = foldKey(style, root);
  const ex = excludes.map((d) => foldKey(style, d));
  return firstWriting(parts, style, (folded, words, dir, valueBases, allValues) =>
    pointsUnder(folded, words, style, dir, rootKey, ex, valueBases, allValues),
  );
}

type Points = (
  folded: string,
  words: readonly string[],
  dir: string,
  valueBases: readonly string[],
  allValues: boolean,
) => boolean;

// firstWriting は、points が真の部分のうち、読むだけでない(> で書くものも含む)最初のものの位置を返す。無ければ -1。
// 環境変数を置くコマンドなら、置いた値は後ろのどの部分の git の -C の先からも解かれうるので、
// すべての部分のすべての語を値とみなし、基準のディレクトリとどの -C の先からも解く。
// そのうえで指す部分があれば、全体を拒否するよう 0 を返す(置いた値が後ろの git を動かしうる)。
function firstWriting(parts: readonly Part[], style: PathStyle, points: Points): number {
  const ats = parts.map((p) => p.at);
  const setsEnv = setsEnvironment(parts.map((p) => p.words));
  const hits = parts.map((p) => points(foldCommand(style, p.seg), p.words, p.dir, setsEnv ? ats : [p.at], setsEnv));
  if (setsEnv && hits.some((h) => h)) {
    return 0;
  }
  return parts.findIndex((p, k) => hits[k] === true && (p.seg.includes(">") || !readsOnly(p.words, style)));
}

// a が b そのものか、b の下かを返す(どちらも key の形)。
export function within(a: string, b: string): boolean {
  return a !== "" && b !== "" && (a === b || a.startsWith(dirPrefix(b)));
}

// パスの最後の要素を返す。Windows では \ も区切りとみなす。
export function lastElement(style: PathStyle, p: string): string {
  const seps = isWindows(style) ? "/\\" : "/";
  let end = p.length;
  while (end > 0 && seps.includes(p.charAt(end - 1))) {
    end--;
  }
  let start = end;
  while (start > 0 && !seps.includes(p.charAt(start - 1))) {
    start--;
  }
  return p.slice(start, end);
}

// 環境変数を置くか動かす語。前置きの語やキーワード(command、!、do、eval など)を挟んでも見逃さないよう、
// 部分の先頭ではなく、コマンド全体の語のどれかで見る(誤って拒否する側に倒れる)。
const envCommands: ReadonlySet<string> = new Set([
  "export",
  "declare",
  "typeset",
  "local",
  "readonly",
  "eval",
  "source",
]);

// コマンドが環境変数を置くか動かすかを返す。parts は区切った部分ごとの語の列。
// 引用符と \ を外した語のどれかが envCommands にあるか NAME=value(追記の NAME+=value も)の形か、. のあとにファイルの語がある部分か、
// set のあとに -a を含むフラグか allexport がある部分があれば置くとみなす。
// NAME=value は、キーワード(do、then、!、time など)のあとに置いても代入になるので、どこにあっても数える。
// . は、あとに - で始まらない語(か --)が続くときだけ数える(ls . や find . -name x の . は読み込みでない)。
function setsEnvironment(parts: readonly (readonly string[])[]): boolean {
  for (const words of parts) {
    const bare = words.map((w) => unquote(w).replaceAll("\\", ""));
    if (bare.some((w) => envCommands.has(w) || isAssignment(w))) {
      return true;
    }
    for (const [k, w] of bare.entries()) {
      const next = bare[k + 1] ?? "";
      if (w === "." && next !== "" && (!next.startsWith("-") || next === "--")) {
        return true;
      }
    }
    const set = bare.indexOf("set");
    if (
      set >= 0 &&
      bare
        .slice(set + 1)
        .some((w) => (w.startsWith("-") && !w.startsWith("--") && w.includes("a")) || w === "allexport")
    ) {
      return true;
    }
  }
  return false;
}

// 書き込みとみなさない向け直し。/dev/null へのもの(2>/dev/null、>/dev/null、&>/dev/null)と fd の複製(2>&1、>&2)。
// & は区切りの記号なので、区切る前に除く。
// fd の数字は、数字だけで 1 語のときに限る(log2>/dev/null は語 log2 と >/dev/null に分かれる)。
const harmlessRedirects =
  /(?:(?<![^\s;|&()<>])\d+|&)?>>?[ \t]*\/dev\/null(?=$|[\s;|&()<>])|(?:(?<![^\s;|&()<>])\d+)?>&(?:\d+|-)(?=$|[\s;|&()<>])/g;

function stripHarmlessRedirects(command: string): string {
  return command.replaceAll(harmlessRedirects, " ");
}

// 語を base からのパスとして key の形(foldKey)にする。~ で始まるものと分からない書き方は "" を返す。
function resolveWord(style: PathStyle, w: string, base: string): string {
  if (w === "" || w.startsWith("~")) {
    return "";
  }
  if (isAbs(style, w)) {
    return foldKey(style, w);
  }
  if (!isRelative(style, w)) {
    return "";
  }
  return foldKey(style, base + "/" + w);
}

// 引用符を除く。
function unquote(w: string): string {
  return w.replaceAll("'", "").replaceAll('"', "");
}

// 語の引用符を外してつないだ形を返す("auro"ra・'aur'"ora"・au\rora を aurora にする)。
// Unix の書き方では \ も外す。Windows の書き方では \ は区切りなので残す。
function bare(style: PathStyle, w: string): string {
  const u = unquote(w);
  return isWindows(style) ? u : u.replaceAll("\\", "");
}

// cd(pushd)の部分なら、移った先を返す。行き先が分からなければ taskKey にする。cd でなければ dir のまま。
function cdTarget(words: readonly string[], style: PathStyle, dir: string, taskKey: string): string {
  const i = commandStart(words);
  const cmd = words[i] ?? "";
  if (cmd !== "cd" && cmd !== "pushd") {
    return dir;
  }
  const rest = words.slice(i + 1);
  while (rest.length > 0 && (rest[0] ?? "").startsWith("-") && rest[0] !== "-") {
    rest.shift();
  }
  const to = resolveWord(style, bare(style, rest.join(" ")), dir);
  return to === "" ? taskKey : to;
}

// git の部分なら、-C を順にたどった先のディレクトリを返す。git でなければ dir のまま。
function gitDir(words: readonly string[], style: PathStyle, dir: string): string {
  const bases = wordBases(words, style, dir);
  return bases.length > 0 ? (bases[bases.length - 1] ?? dir) : dir;
}

// 語ごとに、相対パスを解く基準のディレクトリを返す(最後に 1 つ、すべてを読んだあとの基準を足す)。
// git の部分では、git のあとの語(大域オプションの値も副コマンドの引数も)を、そこまでに -C でたどった先から解く。
// それ以外の語は dir から解く。
function wordBases(words: readonly string[], style: PathStyle, dir: string): string[] {
  const bases: string[] = [];
  let i = commandStart(words);
  for (let k = 0; k <= i && k < words.length; k++) {
    bases.push(dir);
  }
  if (!isGit(style, words[i] ?? "")) {
    for (let k = bases.length; k <= words.length; k++) {
      bases.push(dir);
    }
    return bases;
  }
  let at = dir;
  for (i++; i < words.length && (words[i] ?? "").startsWith("-"); i++) {
    const w = words[i] ?? "";
    bases.push(at);
    if (gitValueOptions.has(w) && i + 1 < words.length) {
      i++;
      bases.push(at);
      if (w === "-C") {
        at = resolveWord(style, bare(style, words[i] ?? ""), at);
      }
    }
  }
  for (; i <= words.length; i++) {
    bases.push(at);
  }
  return bases;
}

// 語を、パスとみなせる片に分ける。: は Windows のドライブ文字(C:)のときは区切らない。
function tokens(word: string, style: PathStyle): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of word) {
    const drive = ch === ":" && isWindows(style) && cur.length === 1;
    if (pathTerminators.includes(ch) && !drive) {
      if (cur !== "") {
        out.push(cur);
      }
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur !== "") {
    out.push(cur);
  }
  return out;
}

// 部分が targets の worktree を指すかを返す。指すのは次のどれか。
// - 基準のディレクトリ(cd のあと)か git の -C の先が worktree の中
// - worktree の絶対パスが、foldCommand した部分 folded に字面で現れる(空白を含むパスのため)
// - <名前> か <名前>/ で始まる語(cwd に関わらない)
// - 語が worktree の中か、worktree を含むディレクトリ(* などの glob は手前のディレクトリで見る)
// 語は引用符を外してつないでから見る(bare)。
// 語は wordBases の基準から解く。先頭の NAME=value の値(GIT_WORK_TREE など)は、git が -C のあとに解くので、
// 基準のディレクトリと valueBases(-C の先)の両方から解く。allValues(環境変数を置くコマンド)なら、すべての語をそうする。
function pointsAt(
  folded: string,
  words: readonly string[],
  style: PathStyle,
  dir: string,
  targets: readonly Worktree[],
  valueBases: readonly string[],
  allValues: boolean,
): boolean {
  const bases = wordBases(words, style, dir);
  const at = bases[bases.length - 1] ?? dir;
  for (const sr of targets) {
    if (within(dir, sr.key) || within(at, sr.key)) {
      return true;
    }
    for (const prefix of spellings(style, sr.key)) {
      for (let i = folded.indexOf(prefix); i >= 0; i = folded.indexOf(prefix, i + 1)) {
        const next = folded.charAt(i + prefix.length);
        if (next === "" || next === "/" || pathTerminators.includes(next)) {
          return true;
        }
      }
    }
  }
  const start = commandStart(words);
  for (const [k, w] of words.entries()) {
    const wordBase = bases[k] ?? dir;
    const isValue = allValues || (k < start && isAssignment(w));
    const candidates = isValue ? [wordBase, ...valueBases] : [wordBase];
    for (const raw of tokens(bare(style, w), style)) {
      let t = foldCommand(style, raw);
      if (t.startsWith("./")) {
        t = t.slice(2);
      }
      for (const sr of targets) {
        if (t === sr.name || t.startsWith(sr.name + "/")) {
          return true;
        }
      }
      const glob = indexGlob(t);
      if (glob >= 0) {
        const slash = t.lastIndexOf("/", glob);
        t = slash < 0 ? "." : t.slice(0, slash + 1);
      }
      for (const base of candidates) {
        const p = resolveWord(style, t, base);
        for (const sr of targets) {
          if (within(p, sr.key) || within(sr.key, p)) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

// 部分が root の下で excludes のどれの下でもない場所を指すかを返す。指すのは次のどれか。
// - 基準のディレクトリ(cd のあと)か git の -C の先がそういう場所
// - root の絶対パスのあとに続くパスが、foldCommand した部分 folded に字面で現れ、そういう場所を指す(空白を含むパスのため)
// - 語がそういう場所か、root を含むディレクトリ(* などの glob は手前のディレクトリで見る)
// 語の解き方は pointsAt と同じ。
function pointsUnder(
  folded: string,
  words: readonly string[],
  style: PathStyle,
  dir: string,
  root: string,
  excludes: readonly string[],
  valueBases: readonly string[],
  allValues: boolean,
): boolean {
  const inside = (p: string) => within(p, root) && !excludes.some((e) => within(p, e));
  const bases = wordBases(words, style, dir);
  const at = bases[bases.length - 1] ?? dir;
  if (inside(dir) || inside(at)) {
    return true;
  }
  for (const prefix of spellings(style, dirPrefix(root))) {
    for (let i = folded.indexOf(prefix); i >= 0; i = folded.indexOf(prefix, i + 1)) {
      // root 自体に空白などが含まれることがあるので、終わりは root/ の後ろから探す
      let end = i + prefix.length;
      while (end < folded.length && !pathTerminators.includes(folded.charAt(end))) {
        end++;
      }
      if (inside(foldKey(style, folded.slice(i, end)))) {
        return true;
      }
    }
  }
  const start = commandStart(words);
  for (const [k, w] of words.entries()) {
    const wordBase = bases[k] ?? dir;
    const isValue = allValues || (k < start && isAssignment(w));
    const candidates = isValue ? [wordBase, ...valueBases] : [wordBase];
    for (const raw of tokens(bare(style, w), style)) {
      let t = foldCommand(style, raw);
      const glob = indexGlob(t);
      if (glob >= 0) {
        const slash = t.lastIndexOf("/", glob);
        t = slash < 0 ? "." : t.slice(0, slash + 1);
      }
      for (const base of candidates) {
        const p = resolveWord(style, t, base);
        if (inside(p) || within(root, p)) {
          return true;
        }
      }
    }
  }
  return false;
}

function indexGlob(t: string): number {
  for (let i = 0; i < t.length; i++) {
    if ("*?[".includes(t.charAt(i))) {
      return i;
    }
  }
  return -1;
}

// 読むだけのコマンド。
const readCommands: ReadonlySet<string> = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "ls",
  "wc",
  "grep",
  "rg",
  "diff",
  "stat",
  "file",
  "find",
  "cd",
  "pushd",
]);

// 読むだけの git の副コマンド。
const gitReadCommands: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "ls-files",
  "rev-parse",
  "grep",
]);

// find のうち、ファイルを消すか書くか、コマンドを動かすもの。
const findWrites: ReadonlySet<string> = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

// 部分の先頭のコマンドが読むだけかを返す。語は引用符を外してつないでから見る(bare)。
// 先頭に NAME=value があれば読むだけとみなさない(GIT_EXTERNAL_DIFF や GIT_CONFIG_* でコマンドを動かせる)。
function readsOnly(raw: readonly string[], style: PathStyle): boolean {
  const words = raw.map((w) => bare(style, w));
  const i = commandStart(words);
  if (words.slice(0, i).some(isAssignment)) {
    return false;
  }
  if (i >= words.length) {
    return true;
  }
  const w = words[i] ?? "";
  if (isGit(style, w)) {
    return gitReadsOnly(words.slice(i + 1));
  }
  const args = words.slice(i + 1);
  const name = commandName(style, w);
  switch (name) {
    case "find":
      return !args.some((a) => findWrites.has(a));
    case "rg":
      // --pre はファイルごとにコマンドを動かす
      return !args.some((a) => a.startsWith("--pre"));
    case "less":
      return !args.some(lessWrites);
    case "file":
      return !args.some(fileWrites);
  }
  return readCommands.has(name);
}

// less の引数がファイルに書くかを返す。-o・-O(短いオプションの束の中も)と --log-file・--LOG-FILE
// (less は長いオプションの略も受けるので --log で始まるもの)はログを書き出す。
// + で始まる引数は始めに動かすコマンドで、s(ファイルに保存)や !(シェル)も動かせる。
function lessWrites(a: string): boolean {
  if (a.startsWith("+")) {
    return true;
  }
  if (a.startsWith("--")) {
    return toLower(a).startsWith("--log");
  }
  return a.startsWith("-") && (a.includes("o") || a.includes("O"));
}

// file の引数がファイルに書くかを返す。-C(--compile)は magic のファイルを書き出す。
function fileWrites(a: string): boolean {
  if (a.startsWith("--")) {
    return a.startsWith("--compile");
  }
  return a.startsWith("-") && a.includes("C");
}

// git の大域オプションのあとの語の列で、読むだけの呼び出しかを返す。
function gitReadsOnly(words: readonly string[]): boolean {
  let i = 0;
  for (; i < words.length && (words[i] ?? "").startsWith("-"); i++) {
    const w = words[i] ?? "";
    // 設定でコマンドを動かせる(core.fsmonitor など)
    if (w === "-c" || w.startsWith("--config-env")) {
      return false;
    }
    if (gitValueOptions.has(w)) {
      i++;
    }
  }
  const sub = words[i] ?? "";
  const args = words.slice(i + 1);
  if (!gitReadCommands.has(sub)) {
    return false;
  }
  // diff・log・show の --output はファイルに書く
  if (args.some((a) => a.startsWith("--output"))) {
    return false;
  }
  // grep の -O はコマンドを動かす
  return !(sub === "grep" && args.some((a) => a.startsWith("-O") || a.startsWith("--open-files-in-pager")));
}

// コマンドの語の最後の要素。Windows では小文字にそろえ、.exe を除く。
function commandName(style: PathStyle, w: string): string {
  const base = lastElement(style, foldCommand(style, w));
  if (isWindows(style) && base.endsWith(".exe")) {
    return base.slice(0, -4);
  }
  return base;
}
