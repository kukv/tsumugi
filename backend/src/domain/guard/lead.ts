// PreToolUse フックで、リードの道具の呼び出しを拒否するかを判定する。
import type { Decision, Request } from "./guard";
import {
  allow,
  bashRunsGit,
  commandStart,
  commits,
  deletesRef,
  dirPrefix,
  editTarget,
  fields,
  gitCommand,
  gitValueOptions,
  isAssignment,
  pathTerminators,
  reasonBranch,
  reasonDeleteRef,
  reasonDeleteTracking,
  reasonPowerShell,
  reasonRemote,
  replaceSeparators,
  switchesBranch,
  usesRemote,
  usesWorktree,
} from "./parts";
import {
  canon,
  foldCommand,
  foldKey,
  isAbs,
  isGit,
  isRelative,
  key,
  type PathStyle,
  spellings,
  styleOf,
} from "./pathstyle";

// リードが触れてよい範囲。パスはどれも絶対パスの文字列。
// own はリードの worktree(どのエージェントにも渡していないチェックアウト)で、detached はその worktree にまだブランチが無いか。
// agents はエージェントの worktree。hostGit は guard.ts の Scope と同じ。
export type LeadScope = {
  readonly taskDir: string;
  readonly own: readonly { readonly dir: string; readonly detached: boolean }[];
  readonly agents: readonly string[];
  readonly hostGit?: boolean;
};

const reasonLeadOutside = "tsumugi: リードの worktree の外のファイルは編集できません。";
const reasonAgentReadOnly = "tsumugi: エージェントの worktree は読むだけにしてください。";

function reasonLeadNoBranch(name: string): string {
  return (
    "tsumugi: worktree（" +
    name +
    "）にまだブランチがありません。変更の内容に合う名前と worktree の名前（" +
    name +
    "）を ws_branch に渡してブランチを切り、やり直してください。"
  );
}

// リードの worktree の外のファイル編集と、ブランチの切り替えと、エージェントの worktree に書くコマンドを拒否する。
// ブランチがまだ無いリードの worktree では、編集とコミットも拒否し、ws_branch に worktree の名前を渡すよう伝える。
// r.detached は見ない(worktree ごとの detached を s.own が持つ)。
// パスの書き方は styleOf(s.taskDir) で決める。resolve の約束は decide と同じ。
export function decideLead(r: Request, s: LeadScope, resolve: (p: string) => string): Decision {
  const style = styleOf(s.taskDir);
  switch (r.tool) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return decideLeadEdit(r, s, style, resolve);
    case "PowerShell":
      return { deny: true, reason: reasonPowerShell };
    case "Bash":
      return decideLeadBash(r, s, style);
  }
  return allow;
}

function decideLeadEdit(r: Request, s: LeadScope, style: PathStyle, resolve: (p: string) => string): Decision {
  const outside: Decision = { deny: true, reason: reasonLeadOutside };
  const resolved = editTarget(r, style, resolve, outside);
  if (typeof resolved !== "string") {
    return resolved;
  }
  for (const o of s.own) {
    const realRoot = resolve(canon(style, o.dir));
    if (realRoot === "") {
      continue;
    }
    if (within(resolved, key(style, realRoot))) {
      if (o.detached) {
        return { deny: true, reason: reasonLeadNoBranch(lastElement(style, o.dir)) };
      }
      return allow;
    }
  }
  return outside;
}

// a が b そのものか、b の下かを返す(どちらも key の形)。
function within(a: string, b: string): boolean {
  return a !== "" && b !== "" && (a === b || a.startsWith(dirPrefix(b)));
}

// パスの最後の要素を返す。Windows では \ も区切りとみなす。
function lastElement(style: PathStyle, p: string): string {
  const seps = style === "windows" ? "/\\" : "/";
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

type Worktree = { readonly key: string; readonly name: string };
type OwnWorktree = Worktree & { readonly detached: boolean };

// Bash のコマンドを、シェルの完全な構文解析をせずに文字列で見る(最善努力)。迷ったら拒否する側に倒す。
// 区切った各部分のうち、エージェントの worktree を指す部分は、読むだけのコマンドでなければ拒否する。
// 指さない部分は、git worktree とブランチの切り替えと、ブランチの無いリードの worktree でのコミットだけを止める。
// cd は後ろの部分の基準のディレクトリを変える(サブシェルの中の cd も後ろへ持ち越す。拒否する側に倒れる)。
function decideLeadBash(r: Request, s: LeadScope, style: PathStyle): Decision {
  if (bashRunsGit(r.command, style, usesWorktree) || bashRunsGit(r.command, style, switchesBranch)) {
    return { deny: true, reason: reasonBranch };
  }
  if (s.hostGit === true && bashRunsGit(r.command, style, usesRemote)) {
    return { deny: true, reason: reasonRemote };
  }
  if (s.hostGit === true && bashRunsGit(r.command, style, deletesRef(false))) {
    return { deny: true, reason: reasonDeleteRef };
  }
  if (s.hostGit === true && bashRunsGit(r.command, style, deletesRef(true))) {
    return { deny: true, reason: reasonDeleteTracking };
  }
  const fold = (p: string) => foldKey(style, p);
  const name = (p: string) => lastElement(style, fold(p));
  const agents: Worktree[] = s.agents.map((d) => ({ key: fold(d), name: name(d) }));
  const own: OwnWorktree[] = s.own.map((o) => ({
    key: fold(o.dir),
    name: lastElement(style, o.dir),
    detached: o.detached,
  }));
  const taskKey = fold(s.taskDir);
  let dir = resolveWord(style, r.cwd, taskKey);
  if (dir === "") {
    dir = taskKey;
  }
  // 語の並びは元のコマンドで見る(foldCommand は Windows で -C を -c にしてしまう)。パスは片ごとにそろえる
  const parts: { seg: string; words: string[]; dir: string; at: string }[] = [];
  for (const seg of replaceSeparators(stripHarmlessRedirects(r.command)).split("\n")) {
    const words = fields(seg);
    parts.push({ seg, words, dir, at: gitDir(words, style, dir) });
    dir = cdTarget(words, style, dir, taskKey);
  }
  // 環境変数を置くコマンドなら、置いた値は後ろのどの部分の git の -C の先からも解かれうるので、
  // すべての部分のすべての語を値とみなし、基準のディレクトリとどの -C の先からも解く
  const ats = parts.map((p) => p.at);
  const setsEnv = setsEnvironment(parts.map((p) => p.words));
  const points = parts.map((p) =>
    pointsAtAgent(foldCommand(style, p.seg), p.words, style, p.dir, agents, setsEnv ? ats : [p.at], setsEnv),
  );
  // 環境変数を置いたうえでエージェントを指すコマンドは、全体を拒否する(置いた値が後ろの git を動かしうる)
  if (setsEnv && points.some((p) => p)) {
    return { deny: true, reason: reasonAgentReadOnly };
  }
  for (const [k, p] of parts.entries()) {
    if (points[k] === true && (p.seg.includes(">") || !readsOnly(p.words, style))) {
      return { deny: true, reason: reasonAgentReadOnly };
    }
    const [sub, args] = gitCommand(p.words, style);
    if (commits(sub, args)) {
      for (const o of own) {
        if (o.detached && within(p.at, o.key)) {
          return { deny: true, reason: reasonLeadNoBranch(o.name) };
        }
      }
    }
  }
  return allow;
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
  const to = resolveWord(style, unquote(rest.join(" ")), dir);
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
        at = resolveWord(style, unquote(words[i] ?? ""), at);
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
    const drive = ch === ":" && style === "windows" && cur.length === 1;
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

// 部分がエージェントの worktree を指すかを返す。指すのは次のどれか。
// - 基準のディレクトリ(cd のあと)か git の -C の先がエージェントの worktree の中
// - エージェントの worktree の絶対パスが、foldCommand した部分 folded に字面で現れる(空白を含むパスのため)
// - <名前> か <名前>/ で始まる語(cwd に関わらない)
// - 語がエージェントの worktree の中か、エージェントの worktree を含むディレクトリ(* などの glob は手前のディレクトリで見る)
// 語は wordBases の基準から解く。先頭の NAME=value の値(GIT_WORK_TREE など)は、git が -C のあとに解くので、
// 基準のディレクトリと valueBases(-C の先)の両方から解く。allValues(環境変数を置くコマンド)なら、すべての語をそうする。
function pointsAtAgent(
  folded: string,
  words: readonly string[],
  style: PathStyle,
  dir: string,
  agents: readonly Worktree[],
  valueBases: readonly string[],
  allValues: boolean,
): boolean {
  const bases = wordBases(words, style, dir);
  const at = bases[bases.length - 1] ?? dir;
  for (const wt of agents) {
    if (within(dir, wt.key) || within(at, wt.key)) {
      return true;
    }
    for (const prefix of spellings(style, wt.key)) {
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
    for (const raw of tokens(w, style)) {
      let t = foldCommand(style, raw);
      if (t.startsWith("./")) {
        t = t.slice(2);
      }
      for (const wt of agents) {
        if (t === wt.name || t.startsWith(wt.name + "/")) {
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
        for (const wt of agents) {
          if (within(p, wt.key) || within(wt.key, p)) {
            return true;
          }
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

// 部分の先頭のコマンドが読むだけかを返す。
// 先頭に NAME=value があれば読むだけとみなさない(GIT_EXTERNAL_DIFF や GIT_CONFIG_* でコマンドを動かせる)。
function readsOnly(words: readonly string[], style: PathStyle): boolean {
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
  }
  return readCommands.has(name);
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
  if (style === "windows" && base.endsWith(".exe")) {
    return base.slice(0, -4);
  }
  return base;
}
