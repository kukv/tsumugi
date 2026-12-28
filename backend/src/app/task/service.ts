// タスクのユースケースと、それが使う境界の型。
// Service のメソッドは、クラスが 1 つのファイルにしか書けないので 1 行で各ファイルの関数に渡し、本体は add.ts・branch.ts・spawn.ts に置く。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import type * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import type * as workspace from "../../domain/workspace/workspace";
import type { Publisher } from "../events";
import { runAll, undoThenThrow } from "../internal/errors";
import { Serial } from "../internal/serial";
import * as addImpl from "./add";
import * as branchImpl from "./branch";
import type { Git } from "./git";
import type { Repository } from "./repository";
import * as spawnImpl from "./spawn";

// WorkspaceFinder はワークスペースを名前で引く。
export interface WorkspaceFinder {
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace>;
}

// Stopper はエージェントのプロセスを止める。実装は session.Manager。
export interface Stopper {
  stop(id: agent.ID, signal?: AbortSignal): Promise<void>;
  // retire はプロセスを止め、以後の send と deliver を断る(閉じる途中のタスクのプロセスを起こさないため)。
  retire(id: agent.ID, signal?: AbortSignal): Promise<void>;
  // reinstate は retire で断っていたのをやめる。Manager の reinstate は起動と停止を挟んで持たれる
  // ロック(op)を取るので、空くのを待つ Promise を返す。失敗しない(reject しない)。
  // close の巻き戻しはこれを await し、reject したらそこで止まるので、実装は reject しないこと。
  reinstate(id: agent.ID): Promise<void>;
}

// TimelineDeleter はエージェントの記録を消す。
export interface TimelineDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// OutboxDeleter はエージェントの溜め置きのメッセージを消す。
export interface OutboxDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// ContextDeleter はエージェントの最後に取れたコンテキストの使用率を消す。
export interface ContextDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// AttachmentDeleter はエージェントの会話に添付したファイルのコピーを消す。
export interface AttachmentDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// ModelLister は最後に取れたモデルの一覧を返す(取れていなければ空)。
export interface ModelLister {
  last(signal?: AbortSignal): Promise<readonly model.Model[]>;
}

// RepoFinder はリポジトリの置き場所の下で見つかったリポジトリを返す。実装は workspace.Service。
export interface RepoFinder {
  repos(signal?: AbortSignal): Promise<repo.Candidate[]>;
}

// Added は add の結果。added はこの呼び出しで足したか(もうあったなら false で、checkout は今のもの)。
export type Added = {
  readonly checkout: task.Checkout;
  readonly added: boolean;
};

// Migration は migrateSolo の結果。migrated は移して保存したタスク、failed は保存に失敗したタスクの ID とそのエラー
// (ソロのまま残るので、次の起動でもう一度試せる)。
export type Migration = {
  readonly migrated: readonly task.Task[];
  readonly failed: readonly { readonly id: task.ID; readonly error: unknown }[];
};

// Dirs はディレクトリの操作。app で fs を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
export interface Dirs {
  exists(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
  removeAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
  // mkdirAll は dir を親ごと作る。すでにあっても投げない。
  mkdirAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
}

// NeedBaseError は repo のデフォルトブランチが分からず、利用者に選んでもらう必要があることを表す。
// ConflictError の子にする(instanceof ConflictError で一致する)。
// message には ConflictError の前置きを付けない。
export class NeedBaseError extends ConflictError {
  readonly repo: repo.Path;
  readonly candidates: readonly branch.Name[];

  constructor(r: repo.Path, candidates: readonly branch.Name[]) {
    super();
    this.message = `${r.toString()} のデフォルトブランチを選んでください`;
    this.repo = r;
    this.candidates = candidates;
  }
}

// FetchFailedError は選んだリポのうち、git fetch に失敗したリポと、その理由を表す。
// NeedBaseError と同じく ConflictError の子で、message には前置きを付けない。
export class FetchFailedError extends ConflictError {
  readonly repos: readonly repo.Path[];
  readonly causes: readonly unknown[]; // repos と同じ順の、git fetch の失敗

  constructor(repos: readonly repo.Path[], causes: readonly unknown[]) {
    super();
    const parts = repos.map((r, i) => {
      const c = causes[i];
      return `${r.toString()}（${c instanceof Error ? c.message : String(c)}）`;
    });
    this.message = "次のリポジトリを取得できませんでした: " + parts.join(", ");
    this.repos = repos;
    this.causes = causes;
  }
}

export type CreateInput = {
  readonly workspace: workspace.Name;
  readonly name: task.Name;
  readonly repos: readonly RepoChoice[];
};

// RepoChoice はタスクを作るときに選んだリポ。
export type RepoChoice = {
  readonly repo: repo.Path;
  readonly base: branch.Name; // 空の値なら自動(デフォルトブランチ)
};

// Service が使うもの。
export type Deps = {
  readonly tasks: Repository;
  readonly workspaces: WorkspaceFinder;
  readonly git: Git;
  readonly dirs: Dirs;
  readonly stopper: Stopper;
  readonly timeline: TimelineDeleter;
  readonly outbox: OutboxDeleter;
  readonly contexts: ContextDeleter;
  readonly attachments: AttachmentDeleter;
  readonly models: ModelLister;
  readonly repos: RepoFinder;
  readonly publisher: Publisher;
  readonly newTaskID: () => task.ID;
  readonly newAgentID: () => agent.ID;
};

const taskDirTaken = "同じ名前のタスクのディレクトリがすでにあります: ";
const closeStopped = "途中で停止しました。もう一度削除してください: ";

// Service はタスクのユースケース。
export class Service {
  private readonly deps: Deps;
  // mu は spawn と cutBranch と cutLeadBranch と close と discard と archive と restore と add と migrateSolo と approve と approvePendingIn を直列にする(閉じている途中に、retire していないエージェントや worktree が増えないように)。
  private readonly mu = new Serial();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  list(signal?: AbortSignal): Promise<task.Task[]> {
    return this.deps.tasks.list(signal);
  }

  // approve は名前のエージェントの spec を承認済みにして保存し、TaskChanged を発行して true を返す。
  // もう承認済みなら、保存も発行もせずに false を返す。リードの名前は ConflictError、居なければ NotFoundError(task.Task.approve)。
  approve(id: task.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean> {
    return this.mu.run(async () => {
      const t = await this.deps.tasks.find(id, signal);
      if (!t.awaitingApproval(name)) return false;
      await this.deps.tasks.update(id, (cur) => cur.approve(name), signal);
      this.deps.publisher.publish({ type: "TaskChanged", task: id });
      return true;
    });
  }

  // approvePendingIn は、ws が spec の承認を求めないなら、ws のタスクの承認待ちのエージェントを全部承認済みにして保存し、
  // タスクごとに TaskChanged を発行する。どのタスクを変えるかは task.approvableIn が決める(求めるなら何もしない)。
  approvePendingIn(ws: workspace.Workspace, signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      for (const t of task.approvableIn(ws, await this.deps.tasks.list(signal))) {
        await this.deps.tasks.update(t.id, (cur) => cur.approveAll(), signal);
        this.deps.publisher.publish({ type: "TaskChanged", task: t.id });
      }
    });
  }

  // rename はタスクの表示名を title にして保存し、TaskChanged を発行する。空の値の title は表示名を消す。
  async rename(id: task.ID, title: task.Title, signal?: AbortSignal): Promise<void> {
    await this.deps.tasks.update(id, (cur) => cur.rename(title), signal);
    this.deps.publisher.publish({ type: "TaskChanged", task: id });
  }

  // chooseModel はタスクのモデルとエフォートを変えて保存し、TaskChanged を発行する。
  // モデルが対応しないエフォートは既定に戻す。動いているエージェントには、次にメッセージを渡すときに効く(session.Manager)。
  async chooseModel(id: task.ID, choice: model.Choice, signal?: AbortSignal): Promise<void> {
    const fitted = model.fit(choice, await this.deps.models.last(signal));
    await this.deps.tasks.update(id, (cur) => cur.choose(fitted), signal);
    this.deps.publisher.publish({ type: "TaskChanged", task: id });
  }

  // create はタスクを作る。リポの数(0 個を含む)に関わらず、リードのいるタスクにする。
  // worktree を作り始めたあとに失敗したら、作ったものを片づけてから投げる。
  async create(input: CreateInput, signal?: AbortSignal): Promise<task.Task> {
    const ws = await this.deps.workspaces.find(input.workspace, signal);
    const picks = await pick(this.deps, input.repos, signal);
    const taskDir = task.dirFor(ws, input.name);
    if (await this.deps.dirs.exists(taskDir, signal)) {
      throw new ConflictError(taskDirTaken + taskDir.toString());
    }
    const cs = task.planCheckouts(taskDir, picks);
    await this.addWorktrees(cs, taskDir, signal);
    try {
      // worktree が無いとタスクのディレクトリができないが、リードの作業場所なので要る
      if (cs.length === 0) await this.deps.dirs.mkdirAll(taskDir, signal);
      return await this.createTask(ws, input.name, cs, signal);
    } catch (e) {
      // 片づけは取り消さない
      return undoThenThrow(e, () => this.cleanup(cs, taskDir));
    }
  }

  // addWorktrees はチェックアウトごとに detached の worktree を作る。途中で失敗したら、作った分とタスクのディレクトリを消す。
  private async addWorktrees(cs: readonly task.Checkout[], taskDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    for (const [i, c] of cs.entries()) {
      try {
        await this.deps.git.addDetachedWorktree(c.repoDir, c.worktree, c.base, signal);
      } catch (e) {
        // git が親のディレクトリだけ作って失敗することがあるので、再試行できるよう消す
        return undoThenThrow(e, () => this.cleanup(cs.slice(0, i), taskDir));
      }
    }
  }

  // createTask はタスクを組んで保存する。リードだけを置き、エージェントはリードの依頼(spawn)で増やす。
  private async createTask(
    ws: workspace.Workspace,
    name: task.Name,
    cs: readonly task.Checkout[],
    signal?: AbortSignal,
  ): Promise<task.Task> {
    const o = agent.newLead(this.deps.newAgentID(), task.dirFor(ws, name));
    const t = task.createWithLead(this.deps.newTaskID(), ws, name, o, cs);
    await this.deps.tasks.save(t, signal);
    return t;
  }

  // migrateSolo は、移す前の保存データにあるソロのタスクをそれぞれ、新しいリードを付け、
  // チェックアウトを元のエージェントの worktree だけにして保存し、TaskChanged を発行する。
  // worktree にもプロセスにも触れない(引き継ぎは orchestration.Service の queueHandoff が溜める)。
  // 1 つのタスクの保存に失敗しても、そのエラーを failed に入れて残りを続ける(途中で投げると、それより前に移したタスクの
  // 引き継ぎを呼び出し元が溜められず、次の起動ではソロとして見つからないため)。一覧を読めないときと、取り消されたときは投げる。
  migrateSolo(signal?: AbortSignal): Promise<Migration> {
    return this.mu.run(async () => {
      const migrated: task.Task[] = [];
      const failed: { id: task.ID; error: unknown }[] = [];
      for (const t of await this.deps.tasks.list(signal)) {
        if (t.mode !== "solo") continue;
        const lead = agent.newLead(this.deps.newAgentID(), t.dir);
        try {
          migrated.push(await this.deps.tasks.update(t.id, (cur) => task.migrateSolo(cur, lead), signal));
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          failed.push({ id: t.id, error });
          continue;
        }
        this.deps.publisher.publish({ type: "TaskChanged", task: t.id });
      }
      return { migrated, failed };
    });
  }

  // cleanup は作った worktree をそれぞれの本体から消し、タスクのディレクトリを消す。途中で失敗しても残りを消す。
  private cleanup(cs: readonly task.Checkout[], taskDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    return runAll([
      ...cs.map((c) => () => this.deps.git.removeWorktree(c.repoDir, c.worktree, true, signal)),
      () => this.deps.dirs.removeAll(taskDir, signal),
    ]);
  }

  // dirtiness は worktree ごとの未コミット・未 push を返す(キーは worktree の toString())。
  // worktree のディレクトリが無ければ、ブランチのコミットだけで数える。
  // ブランチの無い worktree(Worktree.branch が空)は detached で、数えるブランチが無いので、
  // ディレクトリが無ければ clean とする。
  private async dirtiness(t: task.Task, signal?: AbortSignal): Promise<Map<string, task.Dirtiness>> {
    const d = new Map<string, task.Dirtiness>();
    for (const w of t.worktrees()) {
      const present = await this.deps.dirs.exists(w.dir, signal);
      let dirt = new task.Dirtiness({});
      if (present) {
        dirt = await this.deps.git.dirtiness(w.dir, signal);
      } else if (!w.branch.isZero()) {
        dirt = await this.deps.git.branchDirtiness(w.repoDir, w.branch, signal);
      }
      d.set(w.dir.toString(), dirt);
    }
    return d;
  }

  // checkClose はタスクを閉じるのを妨げる worktree を返す。
  async checkClose(id: task.ID, signal?: AbortSignal): Promise<readonly task.Blocker[]> {
    const t = await this.deps.tasks.find(id, signal);
    const d = await this.dirtiness(t, signal);
    return t.blockers(d);
  }

  // archive はエージェントを全員止め、タスクをアーカイブして保存し、TaskChanged を発行する。
  // worktree もブランチも記録も消さないので、未コミット・未 push があってもよい。
  // 止めたままにして、以後の送信を断る(アプリを開き直したあとは、保存した印で session.Manager が断る)。
  // 途中で失敗したら、全員を reinstate してから投げる。
  archive(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      const t = await this.deps.tasks.find(id, signal);
      await this.retire(
        t,
        async () => {
          await this.deps.tasks.update(id, (cur) => cur.archive(), signal);
        },
        signal,
      );
      this.deps.publisher.publish({ type: "TaskChanged", task: id });
    });
  }

  // restore はタスクをアーカイブから戻して保存し、また送れるようにして TaskChanged を発行する。
  // エージェントは起こさない(次に送ったときに、続きから起動する)。
  restore(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      const t = await this.deps.tasks.update(id, (cur) => cur.restore(), signal);
      for (const a of t.members()) {
        await this.deps.stopper.reinstate(a.id);
      }
      this.deps.publisher.publish({ type: "TaskChanged", task: id });
    });
  }

  // close はタスクを閉じる。未コミット・未 push があれば、何も消さずに ConflictError を投げる。
  // 途中で失敗しても、もう一度呼べば残りを片づけられる(消えた worktree とブランチは消し済みとして進む)。
  // 全員を引退させたあとでタスクを消すまでに失敗したときは、もう一度閉じるよう伝える ConflictError(cause に元のエラー)を投げる。
  // 素通しすると internal になり、引退したまま誰にも送れないことと、閉じ直せば片づくことが利用者に見えないため。
  close(id: task.ID, signal?: AbortSignal): Promise<void> {
    // 途中の spawn が終わってから読み、閉じ終わるまで spawn を待たせる
    return this.mu.run(async () => {
      const t = await this.deps.tasks.find(id, signal);
      await this.requireClosable(t, signal);
      // 止まる直前にエージェントが書いたファイルを force で消さないよう、止めてからもう一度確かめる
      await this.retire(t, () => this.requireClosable(t, signal), signal);
      await this.remove(t, false, signal);
    });
  }

  // discard は未コミット・未 push の変更ごとタスクを閉じ、取り込んでいないローカルブランチも消す。
  // 変更の有無は調べない。origin のブランチには触れない。途中で失敗したときの扱いは close と同じ。
  discard(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      const t = await this.deps.tasks.find(id, signal);
      await this.retire(t, async () => {}, signal);
      await this.remove(t, true, signal);
    });
  }

  // remove は止め終えたタスクを消し、メンバーの記録を消す。discard なら取り込んでいないブランチも消す。
  private async remove(t: task.Task, discard: boolean, signal?: AbortSignal): Promise<void> {
    try {
      await this.dismantle(t, discard, signal);
    } catch (e) {
      // 全員を引退させたまま止まり、もう一度閉じるまで誰にも送れないので、それを伝える
      throw new ConflictError(closeStopped + (e instanceof Error ? e.message : String(e)), { cause: e });
    }
    for (const a of t.members()) {
      await this.deps.timeline.delete(a.id, signal);
      await this.deps.outbox.delete(a.id, signal);
      await this.deps.contexts.delete(a.id, signal);
      await this.deps.attachments.delete(a.id, signal);
    }
  }

  // dismantle は worktree とタスクのディレクトリ、ローカルブランチ(discard でなければ取り込み済みだけ)を消し、タスクを消す。
  private async dismantle(t: task.Task, discard: boolean, signal?: AbortSignal): Promise<void> {
    for (const w of t.worktrees()) {
      await this.removeWorktree(w, signal);
    }
    await this.deps.dirs.removeAll(t.dir, signal);
    for (const { repoDir, branch: b, base } of [...t.agents, ...t.checkouts]) {
      if (b.isZero()) continue;
      if (!discard) {
        await this.deps.git.deleteBranchIfMerged(repoDir, b, base, signal);
      } else if (!b.equals(base)) {
        await this.deps.git.deleteBranch(repoDir, b, signal);
      }
    }
    await this.deps.tasks.delete(t.id, signal);
  }

  // retire はメンバー全員を retire で止め(閉じる途中に届いたメッセージでプロセスを起こさないため)、止めたあとに then を呼ぶ。
  // 停止か then が失敗したら、全員を reinstate してから投げる。
  private async retire(t: task.Task, then: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    const members = t.members();
    try {
      for (const a of members) {
        await this.deps.stopper.retire(a.id, signal);
      }
      await then();
    } catch (e) {
      for (const a of members) {
        await this.deps.stopper.reinstate(a.id);
      }
      throw e;
    }
  }

  // requireClosable は今の未コミット・未 push を調べ、あれば ConflictError を投げる。
  private async requireClosable(t: task.Task, signal?: AbortSignal): Promise<void> {
    const d = await this.dirtiness(t, signal);
    t.requireClosable(d);
  }

  // removeWorktree は worktree を消す。止めたあとの requireClosable を通ったか、変更を捨てると決めたあとなので、サブモジュールがあっても消せるよう force で消す。
  // ディレクトリがすでに無ければ、残った登録を prune で消す(登録が残るとブランチを消せないため)。
  private async removeWorktree(w: task.Worktree, signal?: AbortSignal): Promise<void> {
    if (!(await this.deps.dirs.exists(w.dir, signal))) {
      await this.deps.git.pruneWorktrees(w.repoDir, signal);
      return;
    }
    await this.deps.git.removeWorktree(w.repoDir, w.dir, true, signal);
  }

  // 以下、本体は add.ts・branch.ts・spawn.ts にある。

  // branch.ts
  cutBranch(id: task.ID, caller: agent.ID, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name> {
    return this.mu.run(() => branchImpl.cutBranch(this.deps, id, caller, proposed, signal));
  }
  cutLeadBranch(id: task.ID, worktree: agent.Name, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name> {
    return this.mu.run(() => branchImpl.cutLeadBranch(this.deps, id, worktree, proposed, signal));
  }

  // add.ts(mu は fetch のあとで本体が取る)
  add(id: task.ID, ref: string, base: branch.Name, signal?: AbortSignal): Promise<Added> {
    return addImpl.add(this.deps, this.mu, id, ref, base, signal);
  }

  // spawn.ts
  requireSpawnable(id: task.ID, ref: string, proposed: branch.Name, signal?: AbortSignal): Promise<void> {
    return spawnImpl.requireSpawnable(this.deps, id, ref, proposed, signal);
  }
  spawn(
    id: task.ID,
    ref: string,
    proposed: branch.Name,
    title: agent.Title,
    review: boolean,
    signal?: AbortSignal,
  ): Promise<agent.Agent> {
    return this.mu.run(() => spawnImpl.spawn(this.deps, id, ref, proposed, title, review, signal));
  }
}

// 以下はパッケージの中(add.ts・branch.ts・spawn.ts)から使う補助。

// pick は選んだリポを全部 fetch し、base を決める。
export async function pick(d: Deps, repos: readonly RepoChoice[], signal?: AbortSignal): Promise<task.Pick[]> {
  const picks: task.Pick[] = repos.map((c) => ({ repo: c.repo, repoDir: c.repo.dir(), base: c.base }));
  await fetchAll(d, picks, signal);
  for (const [i, p] of picks.entries()) {
    picks[i] = { ...p, base: await resolveBase(d, p.repo, p.repoDir, p.base, signal) };
  }
  return picks;
}

// fetchAll は全部のリポを fetch し、失敗したリポを理由ごと全部集めて FetchFailedError で投げる。
// 素通しすると internal になり、利用者に理由が見えないため、包み直す。
// 取り消されたときは、利用者に見せる失敗ではないので signal.reason をそのまま投げる。
async function fetchAll(d: Deps, picks: readonly task.Pick[], signal?: AbortSignal): Promise<void> {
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
  base: branch.Name,
  signal?: AbortSignal,
): Promise<branch.Name> {
  if (!base.isZero()) return base;
  try {
    return await d.git.defaultBranch(repoDir, signal);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
  }
  const candidates = await d.git.remoteBranches(repoDir, signal);
  throw new NeedBaseError(r, candidates);
}
