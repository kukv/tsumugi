// Codex の道具 ws_exec で、サンドボックスの外で動かすコマンドと、利用者の設定との照合。
// 守りの境目なので、読めない書き方と迷う書き方は断る。
import { ValidationError } from "../errors";
import { gitCommand } from "../guard/parts";
import { toLower, trimSpace } from "../strings";

let create: (value: string, args: readonly string[]) => Command;

// 単純なコマンド 1 つ。シェルを通さないので、起動するファイルと引数に分けて持つ。
export class Command {
  private readonly value: string; // 引用符の外の空白を 1 つにそろえた文字列
  readonly args: readonly string[]; // 先頭が起動するファイル。1 つ以上ある

  private constructor(value: string, args: readonly string[]) {
    this.value = value;
    this.args = args;
  }

  static {
    create = (value, args) => new Command(value, args);
  }

  toString(): string {
    return this.value;
  }

  // 守りと拒否の設定に照らす書き方の全部。引用符や、名前の大文字(macOS では同じファイルを起動する)で字面を変えても見逃さないため。
  forms(): readonly string[] {
    const [name = "", ...rest] = this.args;
    return [...new Set([this.value, this.args.join(" "), [toLower(name), ...rest].join(" ")])];
  }
}

// 後ろのコマンドを動かすか、シェルの中でだけ意味を持つもの。照らしたものと違うコマンドが動くので断る。
const runners: ReadonlySet<string> = new Set(
  "sudo doas eval xargs unshare env command exec nohup time timeout nice stdbuf cd pushd popd source . sh bash zsh dash fish ksh".split(
    " ",
  ),
);

const unusable = (what: string) =>
  new ValidationError(
    `ws_exec で実行できるのは、単純なコマンド 1 つだけです。${what} は使えません。文字として渡すなら '…' で囲んでください`,
  );
const unstartable = (name: string) =>
  new ValidationError(`${name} から始まるコマンドは実行できません。実行したいコマンドを直接渡してください`);

// newCommand は raw をシェルと同じ読み方で引数に分ける。シェルなら別の意味になる書き方は、開かずに断る。
export function newCommand(raw: string): Command {
  if (raw.includes("\0")) throw unusable("NUL 文字");
  let value = "";
  const args: string[] = [];
  let word: string | undefined; // 読んでいる途中の引数。無ければ undefined
  let bare = ""; // word のうち、引用符の外の文字
  let quote = "";
  const endWord = () => {
    if (word === undefined) return;
    if (/\{.*(?:,|\.\.).*\}/.test(bare)) throw unusable("{a,b}");
    args.push(word);
    word = undefined;
    bare = "";
  };
  for (const c of trimSpace(raw)) {
    if (quote === "" && (c === " " || c === "\t")) {
      if (word !== undefined) value += " ";
      endWord();
      continue;
    }
    value += c;
    if (quote !== "'" && "$`\\".includes(c)) throw unusable(c);
    if (quote !== "") {
      if (c === quote) quote = "";
      else word = (word ?? "") + c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else {
      if (c === "\n" || c === "\r") throw unusable("改行");
      if ("&|;<>()*?[".includes(c) || (word === undefined && "#~".includes(c))) throw unusable(c);
      word = (word ?? "") + c;
      bare += c;
    }
  }
  if (quote !== "") throw new ValidationError("コマンドの引用符が閉じていません");
  endWord();
  const name = args[0] ?? "";
  if (name === "") throw new ValidationError("実行するコマンドが空です");
  if (name.includes("/")) throw unstartable("パス");
  if (name.includes("=")) throw unstartable("変数の代入");
  if (runners.has(toLower(name))) throw unstartable(name);
  requireInside([toLower(name), ...args.slice(1)]);
  return create(value, args);
}

// requireInside は、作業場所の外にファイルの木を書く git を断る(Claude Code も、外れたコマンドのうちこれだけは外で動かさない)。
function requireInside(args: readonly string[]): void {
  const [sub, rest] = gitCommand(args, "unix");
  if (sub !== "clone" && sub !== "init" && !(sub === "bundle" && rest[0] === "create")) return;
  const isOutside = (p: string) => p.startsWith("/") || p.startsWith("~") || p.split("/").includes("..");
  if (args.some((a) => isOutside(a) || isOutside(a.slice(a.indexOf("=") + 1)))) {
    throw new ValidationError(`git ${sub} には、作業場所の中を指す相対パスだけを渡してください`);
  }
}

// Policy は、利用者の Claude の設定のうち、照らすのに使う分。どれも Bash(...) の中身の書き方。
export type Policy = {
  readonly excluded: readonly string[]; // サンドボックスの外で動かすもの
  readonly refused: readonly string[]; // 拒否するものと、確認するもの
};

export function isExcluded(p: Policy, c: Command): boolean {
  return p.excluded.some((rule) => matches(rule, c.toString()));
}

export function isRefused(p: Policy, c: Command): boolean {
  return p.refused.some((rule) => c.forms().some((f) => matches(rule, f)));
}

// matches は text が rule に当たるかを返す。
// * は任意の文字の並び。末尾の " *" と、古い書き方の ":*" は、引数が無くても当たる。\* \( \) \\ は、その文字そのもの。
function matches(rule: string, text: string): boolean {
  const body = trimSpace(rule).replace(/:\*$/, " *");
  const hasTail = body.endsWith(" *");
  const source = (hasTail ? body.slice(0, -2) : body).replace(
    /\\([*()\\])|\*|[\\^$.+?()[\]{}|]/g,
    (m, literal?: string) => (m === "*" ? "[^]*" : `\\${literal ?? m}`),
  );
  return new RegExp(`^${source}${hasTail ? "(?: [^]*)?" : ""}$`, "u").test(text);
}
