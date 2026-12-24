// エージェントの成果(差分と PR)を調べ、PR を作るユースケースと、それが使う境界の型
// (Go の internal/app/outcome/service.go に当たる)。
import * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import * as outcome from "../../domain/outcome/outcome";
import type * as task from "../../domain/task/task";

// 断るときの理由(Go の errNoOutcome などに当たる。ConflictError に包んで投げる)。
const errNoOutcome = "オーケストレーターには成果がありません";
const errNoBranch = "まだブランチがありません";
const errNoCommits = "PR にするコミットがありません";
const errNotHosted = "GitHub のリポジトリではないため、PR を作れません";

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Git はエージェントの worktree とブランチを調べ、push する。実装は infra/git に置く。
export interface Git {
  // changes は origin/<base> から b までのコミット済みの差分と、未コミットのファイルを数える。
  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes>;
  // commitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
  commitSubjects(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<string[]>;
  // push は force せずに b を origin の同じ名前へ送る。
  push(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
}

// GitHub は PR を調べ、作る。実装は infra/github に置く。
export interface GitHub {
  // remote は本体の origin を読み、GitHub のリポジトリかを決める。
  remote(repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote>;
  // pullRequests は head の PR を、閉じたものも含めて返す。
  pullRequests(r: outcome.Remote, head: branch.Name, signal?: AbortSignal): Promise<outcome.PullRequest[]>;
  // createPullRequest は push 済みの head から base への PR を作る。
  createPullRequest(
    r: outcome.Remote,
    head: branch.Name,
    base: branch.Name,
    title: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

// Service が使うもの(Go の Deps)。
export type Deps = {
  readonly tasks: Tasks;
  readonly git: Git;
  readonly gitHub: GitHub;
};

// pullRequest の結果。Go の (outcome.PullRequest, outcome.Presence)。
// presence が present のときだけ pr が有る(TS の PullRequest には空の値が無いので Maybe で持つ)。
export type PullRequestLookup = {
  readonly pr: Maybe<outcome.PullRequest>;
  readonly presence: outcome.Presence;
};

const noPullRequest: Maybe<outcome.PullRequest> = { ok: false };

export class Service {
  private readonly d: Deps;

  constructor(d: Deps) {
    this.d = d;
  }

  // エージェントのブランチの差分の量を返す。
  async changes(id: agent.ID, signal?: AbortSignal): Promise<outcome.Changes> {
    const a = await this.find(id, signal);
    return this.d.git.changes(a.worktree, a.branch, a.base, signal);
  }

  // エージェントのブランチの PR と、その有無を返す。GitHub のリポジトリでなければ presenceNotHosted。
  async pullRequest(id: agent.ID, signal?: AbortSignal): Promise<PullRequestLookup> {
    const a = await this.find(id, signal);
    const { pr, presence } = await this.lookup(a, signal);
    return { pr, presence };
  }

  // エージェントのブランチを push して PR を作る。題は最初のコミットの件名、本文は件名の箇条書き。
  // 画面が見たあとでエージェントが PR を作っていることがあるので、push の前に調べ直す。
  async createPullRequest(id: agent.ID, signal?: AbortSignal): Promise<void> {
    const a = await this.find(id, signal);
    const c = await this.d.git.changes(a.worktree, a.branch, a.base, signal);
    if (!c.canOpenPullRequest()) throw new ConflictError(errNoCommits);
    const { remote, pr, presence } = await this.lookup(a, signal);
    if (outcome.isNotHosted(presence)) throw new ConflictError(errNotHosted);
    if (pr.ok) throw new ConflictError(`PR #${pr.value.number} がもうあります`);
    await this.d.git.push(a.worktree, a.branch, signal);
    const subjects = await this.d.git.commitSubjects(a.worktree, a.branch, a.base, signal);
    // 上で確かめたあとに、動いているエージェントがコミットを取り消すことがある
    const [title] = subjects;
    if (title === undefined) throw new ConflictError(errNoCommits);
    await this.d.gitHub.createPullRequest(remote, a.branch, a.base, title, "- " + subjects.join("\n- "), signal);
  }

  // a の本体の origin と、a のブランチの PR を調べる(Go の pullRequest)。GitHub のリポジトリでなければ gh で PR を調べない。
  private async lookup(a: agent.Agent, signal?: AbortSignal): Promise<PullRequestLookup & { readonly remote: outcome.Remote }> {
    const remote = await this.d.gitHub.remote(a.repoDir, signal);
    if (!remote.isGitHub()) return { remote, pr: noPullRequest, presence: outcome.presenceNotHosted };
    const prs = await this.d.gitHub.pullRequests(remote, a.branch, signal);
    const pr = outcome.pick(prs, a.id.issuedAt());
    return { remote, pr, presence: pr.ok ? outcome.presencePresent : outcome.presenceAbsent };
  }

  // 成果を持つエージェントを引く。オーケストレーターか、まだブランチが無ければ ConflictError を投げる。
  private async find(id: agent.ID, signal?: AbortSignal): Promise<agent.Agent> {
    const t = await this.d.tasks.findByAgent(id, signal);
    const a = t.agent(id);
    if (agent.isOrchestrator(a.role)) throw new ConflictError(errNoOutcome);
    if (a.branch.isZero()) throw new ConflictError(errNoBranch);
    return a;
  }
}
