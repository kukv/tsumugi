// PreToolUse フックで、エージェントの道具の呼び出しを拒否するかを判定する(Go の internal/domain/guard に当たる)。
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

export { canon, isAbs, isWindows, key, type PathStyle, styleOf, styleUnix, styleWindows } from "./pathstyle";

// CLI から届いた道具の呼び出しの生の値。
// path は Edit / Write / MultiEdit の file_path か、NotebookEdit の notebook_path。
export type Request = {
  readonly tool: string;
  readonly path: string;
  readonly command: string;
  readonly cwd: string;
  // worktree にまだブランチが無いか。
  readonly detached: boolean;
};

// エージェントが触れてよい範囲。hook が fspath.Abs で検証してから文字列で渡す
// (fspath.Abs は動いている OS で絶対パスかを決めるので、Mac 上で Windows の書き方を確かめられないため)。
// taskDir はタスクのディレクトリ。空なら、ほかの worktree を指すかは見ない。
export type Scope = {
  readonly worktree: string;
  readonly taskDir: string;
};

// 判定の結果。deny のときだけ reason に利用者へ見せる理由が入る。
export type Decision = {
  readonly deny: boolean;
  readonly reason: string;
};

const allow: Decision = { deny: false, reason: "" };

const reasonBranch = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
const reasonNoBranch =
  "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。";
const reasonEmptyPath = "tsumugi: 編集するファイルのパスが分かりません。";
const reasonSibling = "tsumugi: 同じタスクのほかの worktree には触れません。";
const reasonPowerShell = "tsumugi: PowerShell の道具は使えません。Bash を使ってください。";
const reasonTilde = "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。";

// worktree の外のファイル編集と、ブランチの切り替えと、同じタスクのほかの worktree を指すコマンドを拒否する。
// ブランチがまだ無いあいだ(r.detached)は、worktree の中の編集とコミットも拒否し、ws_branch を使うよう伝える。
// PowerShell の道具は、ガードがそのコマンドを見ないので、書き方に関わらず拒否する。
// パスの書き方は styleOf(s.worktree) で決める。
// resolve はシンボリックリンクを解いた実パスを返す(ファイルシステムに触れる処理を呼び出し側に任せ、判定を純粋に保つ)。
// resolve には canon した、.. を字面でたたむ前のパスを渡す(リンクの先で .. をたどるため)。たどりきれないときは "" を返す(拒否する)。
export function decide(r: Request, s: Scope, resolve: (p: string) => string): Decision {
  const style = styleOf(s.worktree);
  switch (r.tool) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return decideEdit(r, s.worktree, style, resolve);
    case "PowerShell":
      return { deny: true, reason: reasonPowerShell };
    case "Bash":
      if (bashRunsGit(r.command, style, usesWorktree)) {
        return { deny: true, reason: reasonBranch };
      }
      if (bashRunsGit(r.command, style, switchesBranch)) {
        if (r.detached) {
          return { deny: true, reason: reasonNoBranch };
        }
        return { deny: true, reason: reasonBranch };
      }
      if (s.taskDir !== "" && bashTouchesSibling(r.command, s, style)) {
        return { deny: true, reason: reasonSibling };
      }
      if (r.detached && bashRunsGit(r.command, style, commits)) {
        return { deny: true, reason: reasonNoBranch };
      }
  }
  return allow;
}

// コマンドの中でパスの終わりとみなす文字。: , = は `docker -v <パス>:/app` や `--mount source=<パス>,target=…` の区切り。
const pathTerminators = " \t\n'\"`;|&()<>:,=";

// Go の strings.IndexAny。s の中で chars のどれかが最初に現れる位置を返す。無ければ -1。
function indexAny(s: string, chars: string): number {
  for (let i = 0; i < s.length; i++) {
    if (chars.includes(s.charAt(i))) {
      return i;
    }
  }
  return -1;
}

// コマンドの中の taskDir/ で始まるパスのどれかが、自分の worktree の外を指すかを見る。
// パスは字面で比べ(シンボリックリンクは解かない)、相対パスは見ない(ベストエフォート)。
// Windows の書き方では、コマンドの写しの区切りと大文字と小文字をそろえ、C:/... と Git Bash の /c/... の両方の書き方で探す。
function bashTouchesSibling(command: string, s: Scope, style: PathStyle): boolean {
  command = foldCommand(style, command);
  const taskKey = dirPrefix(foldKey(style, s.taskDir));
  const wtKey = foldKey(style, s.worktree);
  for (const prefix of spellings(style, taskKey)) {
    for (let rest = command; ; ) {
      const i = rest.indexOf(prefix);
      if (i < 0) {
        break;
      }
      rest = rest.slice(i);
      // taskDir 自体に空白などが含まれることがあるので、終わりは taskDir/ の後ろから探す
      let end = rest.length;
      const j = indexAny(rest.slice(prefix.length), pathTerminators);
      if (j >= 0) {
        end = prefix.length + j;
      }
      const p = foldKey(style, rest.slice(0, end));
      rest = rest.slice(prefix.length);
      // タスクのディレクトリそのものと、.. で外へ出たものは見ない
      if (!p.startsWith(taskKey)) {
        continue;
      }
      if (p !== wtKey && !p.startsWith(dirPrefix(wtKey))) {
        return true;
      }
    }
  }
  return false;
}

function decideEdit(r: Request, worktree: string, style: PathStyle, resolve: (p: string) => string): Decision {
  if (r.path === "") {
    return { deny: true, reason: reasonEmptyPath };
  }
  const outside: Decision = {
    deny: true,
    reason: "tsumugi: 担当の worktree（" + worktree + "）の外のファイルは編集できません。",
  };
  let p = r.path;
  // ~ は誰が展開するか分からないので、相対として cwd とつながない
  if (p.startsWith("~")) {
    return { deny: true, reason: reasonTilde };
  }
  if (!isAbs(style, p)) {
    // 分からない書き方(Windows の /tmp/x、\Users\...、C:x)は黙って通さない
    if (!isRelative(style, p)) {
      return outside;
    }
    // path.Join は .. をたたんでしまうので、つなぐだけにする
    p = r.cwd + "/" + p;
    if (!isAbs(style, p)) {
      return outside;
    }
  }
  const realPath = resolve(canon(style, p));
  const realRoot = resolve(canon(style, worktree));
  if (realPath === "" || realRoot === "") {
    return outside;
  }
  const resolved = key(style, realPath);
  const root = key(style, realRoot);
  if (resolved === root || resolved.startsWith(dirPrefix(root))) {
    if (r.detached) {
      return { deny: true, reason: reasonNoBranch };
    }
    return allow;
  }
  return outside;
}

// key の形のディレクトリの下を表す前置き(末尾が / のもの)を返す。
function dirPrefix(k: string): string {
  return (k.endsWith("/") ? k.slice(0, -1) : k) + "/";
}

// コマンドを区切る記号。長いものを先に置く(Go の strings.Replacer は引数の順に比べる)。
const segmentSeparators: readonly string[] = ["&&", "||", "$(", ";", "|", "&", "(", ")", "`", "{", "}"];

// Go の segmentSeparators.Replace に当たる。前から読み、各位置で segmentSeparators の順に最初に一致したものを改行にする。
function replaceSeparators(command: string): string {
  let out = "";
  let i = 0;
  outer: while (i < command.length) {
    for (const sep of segmentSeparators) {
      if (command.startsWith(sep, i)) {
        out += "\n";
        i += sep.length;
        continue outer;
      }
    }
    out += command.charAt(i);
    i++;
  }
  return out;
}

// Go の unicode.IsSpace と同じ文字を空白とみなす(JS の \s は U+0085 を含まず U+FEFF を含むのでずれる)。
function isSpace(r: string): boolean {
  const c = r.codePointAt(0) ?? 0;
  if (c <= 0xff) {
    return c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d || c === 0x20 || c === 0x85 || c === 0xa0;
  }
  return (
    c === 0x1680 ||
    (0x2000 <= c && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

// Go の strings.Fields。空白の並びで区切り、空の語を除く。
function fields(s: string): string[] {
  const words: string[] = [];
  let word = "";
  for (const r of s) {
    if (isSpace(r)) {
      if (word !== "") {
        words.push(word);
      }
      word = "";
    } else {
      word += r;
    }
  }
  if (word !== "") {
    words.push(word);
  }
  return words;
}

// 後ろのコマンドをそのまま動かす前置きのコマンド。
const wrappers: ReadonlySet<string> = new Set(["env", "command", "exec", "nohup", "time", "sudo"]);

// 次の語を値に取る git の大域オプション。
const gitValueOptions: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
]);

// コマンドを ; && || | & ( ) $( ` { } 改行で区切った各部分に、match に当てはまる git の呼び出しがあるかを見る。
// シェルの完全な構文解析はせず、引用符の中までは見ない(ベストエフォート)。
function bashRunsGit(
  command: string,
  style: PathStyle,
  match: (sub: string, args: readonly string[]) => boolean,
): boolean {
  for (const seg of replaceSeparators(command).split("\n")) {
    const [sub, args] = gitCommand(fields(seg), style);
    if (match(sub, args)) {
      return true;
    }
  }
  return false;
}

// 1 つのコマンドの語の列から、git の副コマンドとその引数を取り出す。git の呼び出しでなければ sub は空。
function gitCommand(words: readonly string[], style: PathStyle): [sub: string, args: readonly string[]] {
  let i = 0;
  // 先頭の NAME=value と、前置きのコマンド(とそのオプション)を飛ばす
  for (; i < words.length; i++) {
    const w = words[i] ?? "";
    if (!(isAssignment(w) || wrappers.has(w) || w.startsWith("-"))) {
      break;
    }
  }
  if (i >= words.length || !isGit(style, words[i] ?? "")) {
    return ["", []];
  }
  i++;
  while (i < words.length && (words[i] ?? "").startsWith("-")) {
    if (gitValueOptions.has(words[i] ?? "")) {
      i++;
    }
    i++;
  }
  if (i >= words.length) {
    return ["", []];
  }
  return [words[i] ?? "", words.slice(i + 1)];
}

function usesWorktree(sub: string, _args: readonly string[]): boolean {
  return sub === "worktree";
}

// git の副コマンドがブランチを切り替えるかを見る。
function switchesBranch(sub: string, args: readonly string[]): boolean {
  switch (sub) {
    case "switch":
      return true;
    case "checkout": {
      // ファイルを戻す形(-- のあとにパスがある)だけを許す
      const sep = args.indexOf("--");
      return sep < 0 || sep === args.length - 1;
    }
  }
  return false;
}

// git の副コマンドがコミットを作るかを見る。
function commits(sub: string, args: readonly string[]): boolean {
  switch (sub) {
    case "commit":
      return true;
    case "merge":
    case "cherry-pick":
    case "revert":
    case "am":
      // 途中でやめる形はコミットを作らない。止めると、衝突したあとに抜け出せなくなる
      return args.length === 0 || (args[0] !== "--abort" && args[0] !== "--quit");
  }
  return false;
}

// NAME=value の形の語か(環境変数の前置き)を返す。
function isAssignment(w: string): boolean {
  const at = w.indexOf("=");
  if (at < 0) {
    return false;
  }
  const name = w.slice(0, at);
  if (name === "") {
    return false;
  }
  let i = 0;
  for (const ch of name) {
    const r = ch.codePointAt(0) ?? 0;
    const upper = 0x41 <= r && r <= 0x5a;
    const lower = 0x61 <= r && r <= 0x7a;
    const digit = 0x30 <= r && r <= 0x39;
    if (r !== 0x5f && !upper && !lower && (i === 0 || !digit)) {
      return false;
    }
    i++;
  }
  return true;
}
