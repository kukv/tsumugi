// エージェントとリードの成果(差分と PR)を調べ、PR を頼むユースケースと、それが使う境界の型。
import * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import * as outcome from "../../domain/outcome/outcome";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { isQueued } from "../session/errors";

// 断るときの理由(ConflictError に包んで投げる)。
const errNoCommits = "PR にするコミットがありません";
const errNotHosted = "GitHub のリポジトリではないため、PR を作れません";

// requestText は「PR を作る」で w の持ち主に届ける知らせ。本文の書き方は同梱スキルの見出しを名指しする。
// リードは worktree を複数持てるので、どの PR かを書く。
function requestText(w: task.OwnedWorktree): string {
  const target = agent.isLead(w.owner.role)
    ? `worktree「${w.name.toString()}」のブランチ ${w.branch.toString()} の PR`
    : "PR";
  return `${target} を作ってください。本文は tsumugi:agent-rules スキルの「PR の本文」の決まりに従ってください。`;
}

// Tasks はエージェント(リードを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Git は worktree とブランチを調べる。実装は infra/git に置く。
export interface Git {
  // changes は origin/<base> から b までのコミット済みの差分と、未コミットのファイルを数える。
  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes>;
}

// Sessions はエージェントにメッセージを届ける。実装は app/session の Manager。
export interface Sessions {
  // deliver は ev を id の時系列に記録して流す。止まっていれば再開して届け、起動に失敗したら溜めて QueuedError を投げる。
  deliver(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
}

// GitHub は PR を調べる。実装は infra/github に置く。
export interface GitHub {
  // remote は本体の origin を読み、GitHub のリポジトリかを決める。
  remote(repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote>;
  // pullRequests は head の PR を、閉じたものも含めて返す。
  pullRequests(r: outcome.Remote, head: branch.Name, signal?: AbortSignal): Promise<outcome.PullRequest[]>;
}

// Service が使うもの。
export type Deps = {
  readonly tasks: Tasks;
  readonly git: Git;
  readonly gitHub: GitHub;
  readonly sessions: Sessions;
  readonly now: () => Date;
};

// pullRequest の結果。PR と、その有無。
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

  // どのメソッドも、id が作業する、名前が name の worktree を調べる(エージェントの worktree の名前はエージェント名)。
  // その worktree が無ければ NotFoundError、まだブランチが無ければ ConflictError(Task.branchedWorktree)。

  // ブランチの差分の量を返す。
  async changes(id: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<outcome.Changes> {
    const w = await this.find(id, name, signal);
    return this.d.git.changes(w.worktree, w.branch, w.base, signal);
  }

  // ブランチの PR と、その有無を返す。GitHub のリポジトリでなければ presenceNotHosted。
  async pullRequest(id: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<PullRequestLookup> {
    const w = await this.find(id, name, signal);
    return this.lookup(w, signal);
  }

  // worktree の持ち主に、PR を作るよう頼む(送り手はアプリ)。本文は持ち主が同梱スキルの決まりで書く。
  // 画面が見たあとで持ち主が PR を作っていることがあるので、頼む前に調べ直す。
  // 止まっていて起動に失敗し、溜めただけ(QueuedError)なら、次に起動したときに届くので成功にする。
  async requestPullRequest(id: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<void> {
    const w = await this.find(id, name, signal);
    const c = await this.d.git.changes(w.worktree, w.branch, w.base, signal);
    if (!c.canOpenPullRequest()) throw new ConflictError(errNoCommits);
    const { pr, presence } = await this.lookup(w, signal);
    if (outcome.isNotHosted(presence)) throw new ConflictError(errNotHosted);
    if (pr.ok) throw new ConflictError(`PR #${pr.value.number} がもうあります`);
    const ev = new timeline.Event({
      kind: timeline.kindMessage,
      role: timeline.roleUser,
      from: timeline.fromApp,
      to: "",
      text: requestText(w),
      at: this.d.now(),
    });
    try {
      await this.d.sessions.deliver(w.owner.id, ev, signal);
    } catch (e) {
      // 業務上の分岐: 溜めてあれば頼み直す必要はない
      if (isQueued(e)) return;
      throw e;
    }
  }

  // w の本体の origin と、w のブランチの PR を調べる。GitHub のリポジトリでなければ gh で PR を調べない。
  // 持ち主(エージェントかリード)が付くより前の PR は、昔の同じ名前のブランチのものとして除く。
  private async lookup(w: task.OwnedWorktree, signal?: AbortSignal): Promise<PullRequestLookup> {
    const remote = await this.d.gitHub.remote(w.repoDir, signal);
    if (!remote.isGitHub()) return { pr: noPullRequest, presence: outcome.presenceNotHosted };
    const prs = await this.d.gitHub.pullRequests(remote, w.branch, signal);
    const pr = outcome.pick(prs, w.owner.id.issuedAt());
    return { pr, presence: pr.ok ? outcome.presencePresent : outcome.presenceAbsent };
  }

  private async find(id: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<task.OwnedWorktree> {
    const t = await this.d.tasks.findByAgent(id, signal);
    return t.branchedWorktree(id, name);
  }
}
