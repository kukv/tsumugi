// 選んだリポを fetch し、元にするブランチを決める。
// パッケージの中の関数。service.ts と add.ts から使う。
import type * as branch from "../../domain/branch/branch";
import { NotFoundError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import type * as repo from "../../domain/repo/repo";
import type * as task from "../../domain/task/task";
import type { Deps } from "./deps";
import { FetchFailedError, NeedBaseError } from "./errors";

// RepoChoice はタスクを作るときに選んだリポ。
export type RepoChoice = {
  readonly repo: repo.Path;
  readonly base: branch.Name | undefined; // undefined なら自動(デフォルトブランチ)
};

// pick は選んだリポを全部 fetch し、base を決める。
export async function pick(d: Deps, repos: readonly RepoChoice[], signal?: AbortSignal): Promise<task.Pick[]> {
  const chosen = repos.map((c) => ({ repo: c.repo, repoDir: c.repo.dir(), base: c.base }));
  await fetchAll(d, chosen, signal);
  const picks: task.Pick[] = [];
  for (const c of chosen) {
    picks.push({ ...c, base: await resolveBase(d, c.repo, c.repoDir, c.base, signal) });
  }
  return picks;
}

// fetchAll は全部のリポを fetch し、失敗したリポを理由ごと全部集めて FetchFailedError で投げる。
// 素通しすると internal になり、利用者に理由が見えないため、包み直す。
// 取り消されたときは、利用者に見せる失敗ではないので signal.reason をそのまま投げる。
async function fetchAll(d: Deps, picks: readonly Omit<task.Pick, "base">[], signal?: AbortSignal): Promise<void> {
  const repos: repo.Path[] = [];
  const causes: unknown[] = [];
  for (const p of picks) {
    try {
      await d.git.fetch(p.repoDir, signal);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      repos.push(p.repo);
      causes.push(e);
    }
  }
  if (repos.length > 0) throw new FetchFailedError(repos, causes);
}

// resolveBase は base を決める。指定がなければデフォルトブランチを引き、分からなければ候補を添えて NeedBaseError を投げる。
async function resolveBase(
  d: Deps,
  r: repo.Path,
  repoDir: fspath.Abs,
  base: branch.Name | undefined,
  signal?: AbortSignal,
): Promise<branch.Name> {
  if (base !== undefined) return base;
  try {
    return await d.git.defaultBranch(repoDir, signal);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
  }
  const candidates = await d.git.remoteBranches(repoDir, signal);
  throw new NeedBaseError(r, candidates);
}
