// エージェントの判定(guard.ts)とリードの判定(lead.ts)が共に使う部品。
import { isSpace } from "../strings";
import type { Decision, Request } from "./guard";
import { canon, isAbs, isGit, isRelative, key, type PathStyle } from "./pathstyle";

export const allow: Decision = { deny: false, reason: "" };

// infra のガードが Agent の isolation: "worktree" を拒否するときにも使う。
export const reasonBranch =
  "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
const reasonEmptyPath = "tsumugi: 編集するファイルのパスが分かりません。";
export const reasonPowerShell = "tsumugi: PowerShell のツールは使えません。Bash を使ってください。";
const reasonTilde = "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。";

// コマンドの中でパスの終わりとみなす文字。: , = は `docker -v <パス>:/app` や `--mount source=<パス>,target=…` の区切り。
export const pathTerminators = " \t\n'\"`;|&()<>:,=";

// 編集の対象を、シンボリックリンクを解いた実パスの key にして返す。
// 拒否するとき(パスが無い、~ で始まる、分からない書き方、たどりきれない)は、拒否の Decision を返す。
// 分からない書き方とたどりきれないときは outside で拒否する。
export function editTarget(
  r: Request,
  style: PathStyle,
  resolve: (p: string) => string,
  outside: Decision,
): Decision | string {
  if (r.path === "") {
    return { deny: true, reason: reasonEmptyPath };
  }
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
    // path.join は .. をたたんでしまうので、つなぐだけにする
    p = r.cwd + "/" + p;
    if (!isAbs(style, p)) {
      return outside;
    }
  }
  const realPath = resolve(canon(style, p));
  if (realPath === "") {
    return outside;
  }
  return key(style, realPath);
}

// key の形のディレクトリの下を表す前置き(末尾が / のもの)を返す。
export function dirPrefix(k: string): string {
  return (k.endsWith("/") ? k.slice(0, -1) : k) + "/";
}

// コマンドを区切る記号。長いものを先に置く(前から順に比べるため)。
const segmentSeparators: readonly string[] = ["&&", "||", "$(", ";", "|", "&", "(", ")", "`", "{", "}"];

// 前から読み、各位置で segmentSeparators の順に最初に一致したものを改行にする。
export function replaceSeparators(command: string): string {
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

// 空白の並びで区切り、空の語を除く。
export function fields(s: string): string[] {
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
export const gitValueOptions: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
]);

// コマンドを ; && || | & ( ) $( ` { } 改行で区切った各部分に、match に当てはまる git の呼び出しがあるかを見る。
// シェルの完全な構文解析はせず、引用符の中までは見ない(ベストエフォート)。
export function bashRunsGit(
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

// 1 つのコマンドの語の列で、先頭の NAME=value と、前置きのコマンド(とそのオプション)を飛ばした位置を返す。
export function commandStart(words: readonly string[]): number {
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i] ?? "";
    if (!(isAssignment(w) || wrappers.has(w) || w.startsWith("-"))) {
      break;
    }
  }
  return i;
}

// 1 つのコマンドの語の列から、git の副コマンドとその引数を取り出す。git の呼び出しでなければ sub は空。
export function gitCommand(words: readonly string[], style: PathStyle): [sub: string, args: readonly string[]] {
  let i = commandStart(words);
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

export function usesWorktree(sub: string, _args: readonly string[]): boolean {
  return sub === "worktree";
}

// git の副コマンドがブランチを切り替えるかを見る。
export function switchesBranch(sub: string, args: readonly string[]): boolean {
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

export const reasonRemote =
  "tsumugi: この PC では、サンドボックスの中から鍵を使えないので、git push・fetch・pull は使えません。送るときは ws_push、取得するときは ws_fetch を使い、取り込みは取得のあとに git merge か git rebase でしてください。";

// git の副コマンドが、鍵の要る origin とのやり取りをするかを見る。
export function usesRemote(sub: string, _args: readonly string[]): boolean {
  return sub === "push" || sub === "fetch" || sub === "pull";
}

export const reasonDeleteRef =
  "tsumugi: この PC では、サンドボックスの中から参照を消せないので、git branch -d と git tag -d は使えません。手元のブランチとタグは ws_delete_ref で消してください。";
export const reasonDeleteTracking =
  "tsumugi: この PC では、サンドボックスの中から参照を消せないので、git branch -dr は使えません。origin で消えたブランチの参照は、ws_fetch で片づきます。";

// git の副コマンドが、手元のブランチかタグ(tracking なら origin/<ブランチ>)を消すかを見る。
// 1 文字のオプションはまとめて書ける。値(--sort -committerdate や -mdone)と取り違えないよう、値を取らないオプションの字だけの語を見る。
export function deletesRef(tracking: boolean): (sub: string, args: readonly string[]) => boolean {
  return (sub, args) => {
    if (sub !== "branch" && sub !== "tag") return false;
    const letters = sub === "branch" ? /^-[acdfilmqrtvCDM]+$/ : /^-[adefilnsv]+$/;
    const flags = args.filter((a) => letters.test(a)).join("");
    const deletes = /d/i.test(flags) || args.some((a) => /^--d(e(l(e(te?)?)?)?)?$/.test(a));
    const remotes = sub === "branch" && (flags.includes("r") || args.some((a) => a.startsWith("--rem")));
    return deletes && remotes === tracking;
  };
}

// git の副コマンドがコミットを作るかを見る。
export function commits(sub: string, args: readonly string[]): boolean {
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

// NAME=value か、追記の NAME+=value の形の語か(環境変数の前置き)を返す。
export function isAssignment(w: string): boolean {
  const at = w.indexOf("=");
  if (at < 0) {
    return false;
  }
  let name = w.slice(0, at);
  if (name.endsWith("+")) {
    name = name.slice(0, -1);
  }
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
