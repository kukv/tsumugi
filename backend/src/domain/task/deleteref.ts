// 手元のブランチとタグを消してよいかの判断(アプリがサンドボックスの外で、リードの代わりに消す ws_delete_ref)。
import type * as branch from "../branch/branch";
import { ConflictError, ValidationError } from "../errors";
import type { Post } from "./publish";
import type { Task } from "./task";

// 消すもの。手元の refs/heads/ か refs/tags/ の下だけ。
export type LocalRef = { readonly kind: "branch" | "tag"; readonly name: branch.Name };

// 消すものを決める。デフォルトブランチと、全部のタスクの担当ブランチ(リード自身と、閉じたエージェントのものも)は断る。
export function refToDelete(
  p: Post,
  want: { readonly branch: branch.Name | undefined; readonly tag: branch.Name | undefined; readonly force: boolean },
  ts: readonly Task[],
): LocalRef {
  const one = "branch と tag は、どちらか 1 つだけ渡してください";
  if (want.tag !== undefined) {
    if (want.branch !== undefined) throw new ValidationError(one);
    if (want.force) throw new ValidationError("force は、ブランチを消すときだけ渡せます");
    return { kind: "tag", name: want.tag };
  }
  const name = want.branch;
  if (name === undefined) throw new ValidationError(one);
  if (name.equals(p.base)) throw new ConflictError(isDefault(name));
  if (posts(p, ts).some((b) => b.equals(name))) {
    throw new ConflictError(`${name.toString()} は、エージェントかリードの担当ブランチなので消せません`);
  }
  return { kind: "branch", name };
}

// posts は、全部のタスクの、p と同じ本体の担当ブランチ。
function posts(p: Post, ts: readonly Task[]): branch.Name[] {
  return ts.flatMap((t) =>
    [...t.agents, ...t.checkouts].flatMap((x) => (x.repoDir.equals(p.repoDir) ? (x.branch ?? []) : [])),
  );
}

// refToDelete が断るブランチの名前。書き方が違うだけの同じものを、調べるときに見つけるために使う。
export function keptBranches(p: Post, ts: readonly Task[]): string[] {
  return [p.base, ...posts(p, ts)].map((b) => b.toString());
}

function isDefault(name: branch.Name): string {
  return `${name.toString()} はデフォルトブランチなので消せません`;
}

// origin に聞いたこと。聞けなければ理由だけ。
export type Asked =
  | {
      readonly kind: "answered";
      // デフォルトブランチ。分からなければ undefined。
      readonly defaultBranch: string | undefined;
      // origin のブランチの今の値のどれかに入っているか。force で消すときは調べず、undefined。
      readonly merged: boolean | undefined;
      // origin のブランチに、手元に無いコミットを指すものがあるか。
      readonly stale: boolean;
    }
  | { readonly kind: "unreachable"; readonly reason: string };

// 消す前に調べたこと。sha は参照の今の値(注釈付きのタグは、タグそのもの)。
export type FoundRef = {
  readonly sha: string;
  // 本体か worktree でチェックアウト中か、rebase か bisect の途中のブランチ。
  readonly inUse: readonly string[];
  // keptBranches と origin のデフォルトブランチと、それが記号参照のときに指す先。タグなら空。
  readonly aimed: readonly string[];
  // 守るブランチ(inUse と aimed)のうち、書き方は違うが、本体のファイルシステムでは同じになるもの。
  readonly same: readonly string[];
  // タグでは聞かないので undefined。
  readonly origin: Asked | undefined;
};

// 消してよいかを確かめる。だめなら、直し方を書いた ConflictError を投げる。
// origin に聞けなくても、force なら消してよい(デフォルトブランチは refToDelete がタスクの記録で見てある)。
export function approveDelete(target: LocalRef, found: FoundRef, force: boolean): void {
  if (target.kind === "tag") return;
  const name = target.name.toString();
  if (found.inUse.includes(name)) {
    throw new ConflictError(
      `${name} は、本体か worktree でチェックアウト中か、rebase か bisect の途中なので消せません`,
    );
  }
  if (found.same.length > 0) {
    throw new ConflictError(
      `${name} は、使用中か、担当かデフォルトのブランチ ${found.same.join("、")} と同じファイルなので消せません`,
    );
  }
  const { origin } = found;
  if (origin?.kind === "answered" && origin.defaultBranch === name) throw new ConflictError(isDefault(target.name));
  if (found.aimed.includes(name)) {
    throw new ConflictError(`${name} は、担当かデフォルトのブランチが記号参照で指しているので消せません`);
  }
  if (force) return;
  const anyway = `それでも消すなら、force に unmerged を渡してください（今の値は ${found.sha}）`;
  if (origin?.kind !== "answered") {
    throw new ConflictError(
      `origin に聞けないので、${name} が取り込まれたかを確かめられません（${origin?.reason ?? "理由は分かりません"}）。${anyway}`,
    );
  }
  if (origin.merged === true) return;
  if (origin.stale) {
    throw new ConflictError(
      `${name} は、手元にある分では origin のどのブランチにも取り込まれていません。origin に手元に無いコミットがあるので、ws_fetch で取得してからやり直してください。${anyway}`,
    );
  }
  throw new ConflictError(
    `${name} は、origin のどのブランチにも取り込まれていません（git branch -d と違い、手元の HEAD にだけ入っているものと、squash でマージしたものは、取り込み済みとみなしません）。${anyway}`,
  );
}

// origin のデフォルトブランチが分からず、タスクの記録だけで見たか。
export function onlyRecorded(found: FoundRef): boolean {
  const { origin } = found;
  return origin !== undefined && (origin.kind === "unreachable" || origin.defaultBranch === undefined);
}

// 消したものを元に戻すコマンド。そのままシェルに貼れる形にする。タグは、注釈と署名も戻る。
export function restoreCommand(p: Post, target: LocalRef, sha: string): string {
  const git = `git -C ${shellWord(p.worktree.toString())}`;
  const name = target.name.toString();
  return target.kind === "branch"
    ? `${git} branch ${shellWord(name)} ${sha}`
    : `${git} update-ref ${shellWord(`refs/tags/${name}`)} ${sha}`;
}

function shellWord(s: string): string {
  return /^[A-Za-z0-9_@%+:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}
