// 利用者が動作を確かめるために、サンドボックスの外で起動するコマンドと、その許可。
import { ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type * as repo from "../repo/repo";
import { trimSpace } from "../strings";

let create: (value: string, args: readonly string[]) => Command;

// 起動するコマンド。シェルを通さないので、起動するファイルと引数に分けて持つ。
export class Command {
  private readonly value: string;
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

  equals(other: Command): boolean {
    return this.value === other.value;
  }
}

const emptyCommand = "起動するコマンドが空です";
const unseenCharacter = "コマンドに、改行や目に見えない文字は使えません";
const unclosedQuote = "コマンドの引用符が閉じていません";
const shellSyntax =
  "コマンドはシェルを通さずに起動するので、&& や | などは使えません。要るときは sh -c '…' の形で渡してください";

// 空白で区切り、' か " で囲んだ所は 1 つにまとめる。\ は文字のまま(Windows のパスを壊さない)。
// シェルの記号は、そのまま引数として渡ると黙って違う動きになるので、囲んでいなければ断る。
// 利用者は画面で見た文字だけを頼りに許可するので、見えない文字も断る。
export function newCommand(raw: string): Command {
  const value = trimSpace(raw);
  if (value === "") throw new ValidationError(emptyCommand);
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw new ValidationError(unseenCharacter);
  const args: string[] = [];
  let cur: string | undefined; // 読んでいる途中の引数。無ければ undefined
  let quote = "";
  for (const c of value) {
    if (quote !== "") {
      if (c === quote) quote = "";
      else cur = (cur ?? "") + c;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur ??= "";
    } else if (c === " ") {
      if (cur !== undefined) args.push(cur);
      cur = undefined;
    } else if ("&|;<>`".includes(c)) {
      throw new ValidationError(shellSyntax);
    } else {
      cur = (cur ?? "") + c;
    }
  }
  if (quote !== "") throw new ValidationError(unclosedQuote);
  if (cur !== undefined) args.push(cur);
  if (args[0] === "") throw new ValidationError(emptyCommand);
  return create(value, args);
}

// 利用者が許可した、リポジトリとコマンドの組。同じ組は、次から確認なしで起動する。
export type Approval = {
  readonly repo: repo.Path;
  readonly command: Command;
};

export function isApproved(all: readonly Approval[], want: Approval): boolean {
  return all.some((a) => a.repo.equals(want.repo) && a.command.equals(want.command));
}

// 起動したもの。id はアプリが動いているあいだだけの番号。
export type Launch = {
  readonly id: string;
  readonly worktree: fspath.Abs;
  readonly name: string; // worktree の名前
  readonly command: Command;
};

// 同じ worktree の同じコマンドか(起動し直すときに、前のものを止める)。
export function isSame(l: Launch, worktree: fspath.Abs, command: Command): boolean {
  return l.worktree.equals(worktree) && l.command.equals(command);
}
