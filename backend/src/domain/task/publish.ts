// push してよいかの判断(アプリがサンドボックスの外で代わりに送る ws_push と ws_fetch)。
import type * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { findCheckout, inUse } from "./checkout";
import type { Task } from "./task";

// 送る人の持ち場。branch は担当のブランチで、まだ切っていなければ undefined。
export type Post = {
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly base: branch.Name;
  readonly branch: branch.Name | undefined;
};

// caller の持ち場を返す。エージェントは担当の worktree。リードは、名前が worktree の、どのエージェントにも渡していないチェックアウト。
export function postOf(t: Task, caller: agent.ID, worktree: agent.Name | undefined): Post {
  if (!t.isLead(caller)) {
    const a = t.agents.find((x) => x.id.equals(caller));
    if (a === undefined) throw new ConflictError("担当の worktree がありません");
    return { repoDir: a.repoDir, worktree: a.worktree, base: a.base, branch: a.branch };
  }
  if (worktree === undefined) throw new ValidationError("worktree の名前を渡してください");
  const c = findCheckout(t, worktree.toString());
  if (inUse(t, c)) {
    throw new ConflictError(
      `${c.name.toString()} はエージェントが使っています。push はそのエージェントに頼んでください`,
    );
  }
  return { repoDir: c.repoDir, worktree: c.worktree, base: c.base, branch: c.branch };
}

// 送るもの。own は担当のブランチか。
export type PushTarget =
  | { readonly kind: "branch"; readonly name: branch.Name; readonly own: boolean }
  | { readonly kind: "tag"; readonly name: branch.Name };

// 送るものを決める。branch も tag も渡さなければ担当のブランチ。
// デフォルトブランチ、ほかの持ち場のブランチ、担当のブランチのほかへの force は断る。
// ts は全部のタスク(同じリポで、ほかの持ち場がブランチを使っていないかを見る)。
export function pushTarget(
  p: Post,
  want: { readonly branch: branch.Name | undefined; readonly tag: branch.Name | undefined; readonly force: boolean },
  ts: readonly Task[],
): PushTarget {
  if (want.tag !== undefined) {
    if (want.branch !== undefined) throw new ValidationError("branch と tag は、どちらか 1 つだけ渡してください");
    if (want.force) throw new ConflictError("タグは force で送れません");
    return { kind: "tag", name: want.tag };
  }
  const name = want.branch ?? p.branch;
  if (name === undefined) throw new ConflictError("まだブランチがありません。ws_branch でブランチを切ってください");
  if (name.equals(p.base)) throw new ConflictError(defaultBranch(name));
  const own = p.branch !== undefined && name.equals(p.branch);
  if (!own && usedElsewhere(p, name, ts)) {
    throw new ConflictError(`${name.toString()} は、ほかのエージェントかリードが使っているブランチなので送れません`);
  }
  if (!own && want.force) throw new ConflictError("force で送れるのは、担当のブランチだけです");
  return { kind: "branch", name, own };
}

function defaultBranch(name: { toString(): string }): string {
  return `デフォルトブランチ（${name.toString()}）には push できません。ブランチを送って PR を作ってください`;
}

function usedElsewhere(p: Post, name: branch.Name, ts: readonly Task[]): boolean {
  return ts.some((t) =>
    [...t.agents, ...t.checkouts].some(
      (x) => x.repoDir.equals(p.repoDir) && !x.worktree.equals(p.worktree) && x.branch?.equals(name) === true,
    ),
  );
}

// 送る前に git で調べたこと。SHA は git の 16 進のまま。
export type Outgoing = {
  // 送るもの(タグは、タグそのもの)。
  readonly sha: string;
  // origin の今の値。無ければ undefined。known は手元にあるか。
  readonly remote: { readonly sha: string; readonly known: boolean } | undefined;
  // 最後に取得か push で見た、origin の値。
  readonly seen: string | undefined;
  // origin のデフォルトブランチ。分からなければ undefined。
  readonly defaultBranch: string | undefined;
  // 署名を求めるのに付いていない、origin に無いコミット。求めないなら空。
  readonly unsigned: readonly string[];
  // 署名を求めるのに付いていないタグか。
  readonly unsignedTag: boolean;
  // origin のブランチに、手元に無いコミットを指すものがあるか。
  readonly stale: boolean;
  // 送る前に中で流す、リポの pre-push フックのコマンド。無ければ undefined。
  readonly prePush: string | undefined;
};

// 送ってよいかを確かめる。だめなら、直し方を書いた ConflictError を投げる。
// force のときは、origin がその値のままなら上書きする値(lease)を返す。上書きしないなら undefined。
export function approvePush(
  target: PushTarget,
  out: Outgoing,
  opts: { readonly force: boolean; readonly hooksPassed: boolean },
): string | undefined {
  if (target.kind === "branch" && target.name.toString() === out.defaultBranch) {
    throw new ConflictError(defaultBranch(target.name));
  }
  if (target.kind === "tag" && out.remote !== undefined && out.remote.sha !== out.sha) {
    throw new ConflictError(`タグ ${target.name.toString()} は origin に別のものがあります。違う名前にしてください`);
  }
  if (out.unsignedTag) {
    throw new ConflictError("タグに署名がありません。git tag -d で消し、git tag -s で付け直してください");
  }
  if (out.unsigned.length > 0) throw new ConflictError(unsigned(out));
  const lease = opts.force ? leaseOf(out) : undefined;
  if (out.prePush !== undefined && !opts.hooksPassed) {
    throw new ConflictError(
      `このリポには pre-push フックがあります。worktree の一番上で次を流し、通ったら hooks に passed を渡して、もう一度送ってください: ${out.prePush}`,
    );
  }
  return lease;
}

function unsigned(out: Outgoing): string {
  const list = out.unsigned.slice(0, 5).map((s) => s.slice(0, 12));
  const more = out.unsigned.length > list.length ? ` ほか ${out.unsigned.length - list.length} 個` : "";
  const oldest = out.unsigned.at(-1) ?? "";
  const how = out.stale
    ? "先に ws_fetch で取得して、もう一度送ってください。それでも断られたら、"
    : "次で署名を付け直してから送ってください。";
  return `署名の無いコミットがあります（${list.join("、")}${more}）。${how}git rebase --exec 'git commit --amend --no-edit' ${oldest.slice(0, 12)}^`;
}

function leaseOf(out: Outgoing): string | undefined {
  // origin にまだ無ければ、上書きするものが無い
  if (out.remote === undefined) return undefined;
  if (out.seen !== out.remote.sha || !out.remote.known) {
    throw new ConflictError(
      "origin のブランチが、最後に見たときから変わっています。ws_fetch で取得し、消えるコミットが無いかを確かめてから送ってください",
    );
  }
  return out.remote.sha;
}
