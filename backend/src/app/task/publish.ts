// Service の push と fetch と deleteRef の本体。サンドボックスの中から鍵を使えず、参照も消せないところで、アプリがエージェントの代わりに git を流す。
// 境界の型 HostGit もここに置く。実装は infra/git/hostgit.ts。
import type * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as task from "../../domain/task/task";
import type { Serial } from "../internal/serial";
import type { Deps } from "./deps";

// Place は git を流す持ち場。untrusted はエージェントが書ける場所で、そこから来た設定は使わない。
export type Place = {
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly untrusted: readonly fspath.Abs[];
};

// HostGit は、エージェントが書ける場所の hooks や設定の命令を動かさずに、サンドボックスの外で流す git。
export interface HostGit {
  // inspect は target を送る前に、origin の今の値と、送るコミットを調べる。何も書き換えない。
  inspect(p: Place, target: task.PushTarget, signal?: AbortSignal): Promise<task.Outgoing>;
  // clones は others のうち、origin が repoDir と同じ本体を返す。
  clones(repoDir: fspath.Abs, others: readonly fspath.Abs[], signal?: AbortSignal): Promise<readonly fspath.Abs[]>;
  // push は sha を target として送り、origin/<ブランチ> の参照を進める。
  // origin が lease の値(undefined なら、まだ無いこと)のままのときだけ送る。早送りかは見ない(approvePush が確かめる)。
  push(p: Place, target: task.PushTarget, sha: string, lease: string | undefined, signal?: AbortSignal): Promise<void>;
  // fetch は remote から取得し、消えたブランチの参照を消す。
  fetch(p: Place, remote: string, signal?: AbortSignal): Promise<void>;
  // inspectRef は、target を消す前に、今の値と、使っている所と、origin に取り込まれたかを調べる。何も書き換えない。
  // kept は消してはいけないブランチの名前。書き方が違うだけの同じものを見つけるのに使う。force なら、取り込まれたかは調べない。
  inspectRef(
    p: Place,
    target: task.LocalRef,
    kept: readonly string[],
    force: boolean,
    signal?: AbortSignal,
  ): Promise<task.FoundRef>;
  // deleteRef は、今の値が sha のときだけ、手元の target を消す。origin の側は消さない。
  deleteRef(p: Place, target: task.LocalRef, sha: string, signal?: AbortSignal): Promise<void>;
  // skipped は、送ったあとに知らせるだけなので、調べられなくても投げずに空を返す。
  // 返すのは、サンドボックスの身代わりと同じ名前なので git add で入らない、中身のあるファイルを返す。
  skipped(p: Place, signal?: AbortSignal): Promise<string[]>;
}

// PushInput は push の入力。worktree はリードだけが渡す。hooksPassed は、リポの pre-push フックを中で通したか。
export type PushInput = {
  readonly worktree: agent.Name | undefined;
  readonly branch: branch.Name | undefined;
  readonly tag: branch.Name | undefined;
  readonly force: boolean;
  readonly hooksPassed: boolean;
};

// FetchInput は fetch の入力。worktree はリードだけが渡す。
export type FetchInput = {
  readonly worktree: agent.Name | undefined;
  readonly remote: string;
};

// DeleteRefInput は deleteRef の入力。branch と tag はどちらか 1 つ。force は、取り込まれていないブランチも消すか。
export type DeleteRefInput = {
  readonly worktree: agent.Name;
  readonly branch: branch.Name | undefined;
  readonly tag: branch.Name | undefined;
  readonly force: boolean;
};

// Deleted は deleteRef の結果。restore は元に戻すコマンド。
// onlyBase は、origin のデフォルトブランチが分からず、タスクの記録だけで見たときの、その記録の名前。
export type Deleted = {
  readonly target: task.LocalRef;
  readonly sha: string;
  readonly restore: string;
  readonly onlyBase: branch.Name | undefined;
};

// Pushed は push の結果。skipped は HostGit の skipped。
export type Pushed = { readonly target: task.PushTarget; readonly sha: string; readonly skipped: readonly string[] };

// Lock は本体のリポごとの順番待ち。
type Lock = (repoDir: fspath.Abs) => Serial;

function hostGit(d: Deps): HostGit {
  if (d.hostGit === undefined) throw new ConflictError("この PC では、git push と git fetch をそのまま使ってください");
  return d.hostGit;
}

async function find(
  d: Deps,
  id: task.ID,
  caller: agent.ID,
  worktree: agent.Name | undefined,
  signal?: AbortSignal,
): Promise<{ post: task.Post; place: Place; all: readonly task.Task[] }> {
  const post = task.postOf(await d.tasks.find(id, signal), caller, worktree);
  const all = await d.tasks.list(signal);
  return { post, all, place: { repoDir: post.repoDir, worktree: post.worktree, untrusted: all.map((t) => t.dir) } };
}

export async function push(
  d: Deps,
  lock: Lock,
  id: task.ID,
  caller: agent.ID,
  input: PushInput,
  signal?: AbortSignal,
): Promise<Pushed> {
  const git = hostGit(d);
  const { post, place, all } = await find(d, id, caller, input.worktree, signal);
  const others = task.otherRepos(post, all);
  const same = input.branch === undefined ? [] : await git.clones(post.repoDir, others, signal);
  const target = task.pushTarget(post, input, all, same);
  return lock(place.repoDir).run(async () => {
    const out = await git.inspect(place, target, signal);
    const lease = task.approvePush(target, out, input);
    await git.push(place, target, out.sha, lease, signal);
    return { target, sha: out.sha, skipped: await git.skipped(place, signal) };
  });
}

export async function fetch(
  d: Deps,
  lock: Lock,
  id: task.ID,
  caller: agent.ID,
  input: FetchInput,
  signal?: AbortSignal,
): Promise<void> {
  const git = hostGit(d);
  const { place } = await find(d, id, caller, input.worktree, signal);
  await lock(place.repoDir).run(() => git.fetch(place, input.remote, signal));
}

export async function deleteRef(
  d: Deps,
  lock: Lock,
  id: task.ID,
  caller: agent.ID,
  input: DeleteRefInput,
  signal?: AbortSignal,
): Promise<Deleted> {
  const git = hostGit(d);
  const { post, place, all } = await find(d, id, caller, input.worktree, signal);
  const target = task.refToDelete(post, input, all);
  return lock(place.repoDir).run(async () => {
    const found = await git.inspectRef(place, target, task.keptBranches(post, all), input.force, signal);
    task.approveDelete(target, found, input.force);
    await git.deleteRef(place, target, found.sha, signal);
    return {
      target,
      sha: found.sha,
      restore: task.restoreCommand(post, target, found.sha),
      onlyBase: task.onlyRecorded(found) ? post.base : undefined,
    };
  });
}
