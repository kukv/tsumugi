// app/task のテスト用のインメモリのフェイク。
// テストを持たない補助。テストのファイルからだけ import する。発行先のフェイクは apptest の Recorder を使う。
import type * as agent from "../../../domain/agent/agent";
import * as branch from "../../../domain/branch/branch";
import { NotFoundError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import type * as repo from "../../../domain/repo/repo";
import * as task from "../../../domain/task/task";
import * as workspace from "../../../domain/workspace/workspace";
import type {
  AgentDataDeleter,
  Dirs as TaskDirs,
  RepoFinder,
  Sender as TaskSender,
  SpecReviews as TaskSpecReviews,
  Stopper as TaskStopper,
  WorkspaceFinder,
} from "../deps";
import type { Git as TaskGit } from "../git";
import type { HostGit as TaskHostGit, Place } from "../publish";
import type { Repository as TaskRepository } from "../repository";

// Repository は task の Repository のインメモリ実装。
export class Repository implements TaskRepository {
  items: task.Task[] = [];
  broken: task.Unreadable[] = []; // unreadable の結果
  saveErr: unknown; // save が投げるエラー
  updateErr: unknown; // update が投げるエラー(fn は呼ばない)

  async list(): Promise<task.Task[]> {
    return [...this.items];
  }

  async unreadable(): Promise<task.Unreadable[]> {
    return this.broken;
  }

  async find(id: task.ID): Promise<task.Task> {
    const t = this.items.find((it) => it.id.equals(id));
    if (t === undefined) throw new NotFoundError(`task ${id.toString()}`);
    return t;
  }

  async findByAgent(id: agent.ID): Promise<task.Task> {
    const t = this.items.find((it) => it.members().some((a) => a.id.equals(id)));
    if (t === undefined) throw new NotFoundError(`agent ${id.toString()}`);
    return t;
  }

  async save(t: task.Task): Promise<void> {
    if (this.saveErr !== undefined) throw this.saveErr;
    const i = this.items.findIndex((it) => it.id.equals(t.id));
    if (i >= 0) {
      this.items[i] = t;
      return;
    }
    this.items.push(t);
  }

  // update は本物と同じく、読んでから書くまでを割り込ませない(fn は同期なので、await を挟まずに書く)。
  async update(id: task.ID, fn: (cur: task.Task) => task.Task): Promise<task.Task> {
    if (this.updateErr !== undefined) throw this.updateErr;
    const i = this.items.findIndex((it) => it.id.equals(id));
    const cur = this.items[i];
    if (cur === undefined) throw new NotFoundError(`task ${id.toString()}`);
    const next = fn(cur);
    this.items[i] = next;
    return next;
  }

  async delete(id: task.ID): Promise<void> {
    const i = this.items.findIndex((it) => it.id.equals(id));
    if (i < 0) throw new NotFoundError(`task ${id.toString()}`);
    this.items.splice(i, 1);
  }
}

// Workspaces は WorkspaceFinder のインメモリ実装。
export class Workspaces implements WorkspaceFinder {
  readonly items: readonly workspace.Workspace[];

  constructor(items: readonly workspace.Workspace[]) {
    this.items = items;
  }

  async find(name: workspace.Name): Promise<workspace.Workspace> {
    const w = this.items.find((it) => it.name.equals(name));
    if (w === undefined) throw new NotFoundError(`workspace ${name.toString()}`);
    return w;
  }
}

// Repos は RepoFinder のインメモリ実装。呼ばれた回数を数える。
export class Repos implements RepoFinder {
  items: repo.Candidate[] = [];
  calls = 0;

  async repos(): Promise<repo.Candidate[]> {
    this.calls++;
    return [...this.items];
  }
}

// Dirs は task の Dirs のインメモリ実装。ディレクトリを集合で持つ(キーは fspath.Abs の toString())。
export class Dirs implements TaskDirs {
  readonly present = new Set<string>();
  readonly removed: fspath.Abs[] = [];
  err: unknown; // removeAll が投げるエラー(エラーのときは何も消さない)

  // has は dir が「ある」かを返す。
  has(dir: fspath.Abs): boolean {
    return this.present.has(dir.toString());
  }

  add(dir: fspath.Abs): void {
    this.present.add(dir.toString());
  }

  drop(dir: fspath.Abs): void {
    this.present.delete(dir.toString());
  }

  async exists(dir: fspath.Abs): Promise<boolean> {
    return this.has(dir);
  }

  async mkdirAll(dir: fspath.Abs): Promise<void> {
    this.add(dir);
  }

  // removeAll は dir とその下のディレクトリを消す。無くても投げない。
  async removeAll(dir: fspath.Abs): Promise<void> {
    this.removed.push(dir);
    if (this.err !== undefined) throw this.err;
    const prefix = dir.toString() + fspath.separator;
    for (const p of this.present) {
      if (p === dir.toString() || p.startsWith(prefix)) {
        this.present.delete(p);
      }
    }
  }
}

// Call は Git への 1 回の呼び出し。使わない引数は空の値。
export type Call = {
  readonly method: string;
  readonly repoDir: fspath.Abs;
  readonly path: fspath.Abs; // worktree のパス
  // branchExists・switchCreate・undoSwitchCreate・deleteBranchIfMerged のブランチ、addDetachedWorktree・remoteCommit の base
  readonly branch: branch.Name | undefined;
  readonly force: boolean; // removeWorktree の force
};

// Ref はリポの中のブランチ。
export type Ref = {
  readonly repoDir: fspath.Abs;
  readonly branch: branch.Name;
};

// initialCommit は、remoteCommits に入れていないリポの base の先端。
const initialCommit = "1".repeat(40);

function refKey(r: Ref): string {
  return `${r.repoDir.toString()}\u0000${r.branch.toString()}`;
}

function call(c: Partial<Call> & { method: string }): Call {
  return { repoDir: fspath.zeroAbs, path: fspath.zeroAbs, branch: undefined, force: false, ...c };
}

// Git は task の Git のフェイク。呼び出しを順に記録し、メソッドごとに投げるエラーを差し替えられる。
// ブランチはリポごとに持ち、本物の git と同じく、あるブランチは作れず、worktree で使っているブランチは消せない。
// メソッドの名前は PascalCase で記録する。
export class Git implements TaskGit {
  // dirs は worktree の有無を持つ。addDetachedWorktree が worktree と親のタスクのディレクトリを「ある」ことにし、
  // removeWorktree が worktree を消す。
  readonly dirs: Dirs;

  calls: Call[] = [];
  // errs はメソッド名ごとに投げるエラー。
  readonly errs = new Map<string, unknown>();
  // fail は呼び出しごとに投げるエラーを決める(リポや回数で変えたいとき)。undefined を返せば errs を見る。
  // 途中でほかの呼び出しを割り込ませるため、Promise を返してもよい(待ってから続ける)。
  fail: ((c: Call) => unknown) | undefined;

  defaultName: branch.Name | undefined; // defaultBranch の結果。undefined なら NotFoundError
  remote: branch.Name[] = []; // remoteBranches の結果
  // branches はリポごとにあるブランチ(ローカルかリモート)。switchCreate が足し、deleteBranchIfMerged が消す。
  readonly branches = new Map<string, Ref>();
  readonly dirt = new Map<string, task.Dirtiness>(); // worktree ごと(キーは toString())
  // branchDirt は worktree が無いときの branchDirtiness の結果(キーはブランチ名)。
  readonly branchDirt = new Map<string, task.Dirtiness>();

  // remoteCommits は origin の base の先端の SHA(キーは本体)。無ければ initialCommit。
  readonly remoteCommits = new Map<string, string>();
  // headCommits は worktree ごとの HEAD の SHA。addDetachedWorktree が、そのときの origin の先端を入れる。
  readonly headCommits = new Map<string, string>();

  // heads は worktree ごとの本体と今のブランチ(ブランチが undefined なら detached)。
  private readonly heads = new Map<
    string,
    { readonly repoDir: fspath.Abs; readonly branch: branch.Name | undefined }
  >();

  constructor(init: { dirs: Dirs; defaultBranch: branch.Name }) {
    this.dirs = init.dirs;
    this.defaultName = init.defaultBranch;
  }

  private async record(c: Call): Promise<void> {
    this.calls.push(c);
    if (this.fail !== undefined) {
      const err = await this.fail(c);
      if (err !== undefined) throw err;
    }
    const err = this.errs.get(c.method);
    if (err !== undefined) throw err;
  }

  // called は method の呼び出しを順に返す。
  called(method: string): Call[] {
    return this.calls.filter((c) => c.method === method);
  }

  // methods は呼ばれたメソッド名を順に返す。
  methods(): string[] {
    return this.calls.map((c) => c.method);
  }

  // addBranch は repoDir に b があることにする。
  addBranch(repoDir: fspath.Abs, b: branch.Name): void {
    this.branches.set(refKey({ repoDir, branch: b }), { repoDir, branch: b });
  }

  // hasBranch は repoDir に b があるかを返す。
  hasBranch(repoDir: fspath.Abs, b: branch.Name): boolean {
    return this.branches.has(refKey({ repoDir, branch: b }));
  }

  async fetch(repoDir: fspath.Abs): Promise<void> {
    await this.record(call({ method: "Fetch", repoDir }));
  }

  async defaultBranch(repoDir: fspath.Abs): Promise<branch.Name> {
    await this.record(call({ method: "DefaultBranch", repoDir }));
    if (this.defaultName === undefined) throw new NotFoundError("default branch");
    return this.defaultName;
  }

  async remoteBranches(repoDir: fspath.Abs): Promise<branch.Name[]> {
    await this.record(call({ method: "RemoteBranches", repoDir }));
    return [...this.remote];
  }

  async branchExists(repoDir: fspath.Abs, b: branch.Name): Promise<boolean> {
    await this.record(call({ method: "BranchExists", repoDir, branch: b }));
    return this.hasBranch(repoDir, b);
  }

  async addDetachedWorktree(repoDir: fspath.Abs, path: fspath.Abs, base: branch.Name): Promise<void> {
    await this.record(call({ method: "AddDetachedWorktree", repoDir, path, branch: base }));
    this.dirs.add(path.dir());
    this.dirs.add(path);
    this.heads.set(path.toString(), { repoDir, branch: undefined });
    this.headCommits.set(path.toString(), this.remoteCommits.get(repoDir.toString()) ?? initialCommit);
  }

  async remoteCommit(repoDir: fspath.Abs, base: branch.Name): Promise<string> {
    await this.record(call({ method: "RemoteCommit", repoDir, branch: base }));
    return this.remoteCommits.get(repoDir.toString()) ?? initialCommit;
  }

  // headCommit は worktree が無ければ、本物の git と同じく投げる。
  async headCommit(worktree: fspath.Abs): Promise<string> {
    await this.record(call({ method: "HeadCommit", path: worktree }));
    const sha = this.headCommits.get(worktree.toString());
    if (sha === undefined) throw new Error(`tasktest: worktree がない: ${worktree.toString()}`);
    return sha;
  }

  // switchCreate は本物の git と同じく、worktree が無いか、同じ名前のブランチがあれば投げる。
  async switchCreate(worktree: fspath.Abs, b: branch.Name): Promise<void> {
    await this.record(call({ method: "SwitchCreate", path: worktree, branch: b }));
    const h = this.heads.get(worktree.toString());
    if (h === undefined) throw new Error(`tasktest: worktree がない: ${worktree.toString()}`);
    const ref = { repoDir: h.repoDir, branch: b };
    if (this.branches.has(refKey(ref))) throw new Error(`tasktest: ブランチ ${b.toString()} はもうある`);
    this.branches.set(refKey(ref), ref);
    this.heads.set(worktree.toString(), ref);
  }

  // undoSwitchCreate は本物の git と同じく、worktree が b にいなければ投げる。
  async undoSwitchCreate(worktree: fspath.Abs, b: branch.Name): Promise<void> {
    await this.record(call({ method: "UndoSwitchCreate", path: worktree, branch: b }));
    const h = this.heads.get(worktree.toString());
    if (h === undefined || !h.branch?.equals(b)) {
      throw new Error(`tasktest: worktree ${worktree.toString()} は ${b.toString()} にいない`);
    }
    this.branches.delete(refKey({ repoDir: h.repoDir, branch: b }));
    this.heads.set(worktree.toString(), { repoDir: h.repoDir, branch: undefined });
  }

  // dirtiness は worktree が無ければ、本物の git と同じく投げる。
  async dirtiness(worktree: fspath.Abs): Promise<task.Dirtiness> {
    await this.record(call({ method: "Dirtiness", path: worktree }));
    if (!this.dirs.has(worktree)) throw new Error(`tasktest: worktree がない: ${worktree.toString()}`);
    return this.dirt.get(worktree.toString()) ?? new task.Dirtiness({});
  }

  async branchDirtiness(repoDir: fspath.Abs, b: branch.Name): Promise<task.Dirtiness> {
    await this.record(call({ method: "BranchDirtiness", repoDir, branch: b }));
    return this.branchDirt.get(b.toString()) ?? new task.Dirtiness({});
  }

  // removeWorktree は worktree が無ければ、本物の git と同じく投げる。
  async removeWorktree(repoDir: fspath.Abs, path: fspath.Abs, force: boolean): Promise<void> {
    await this.record(call({ method: "RemoveWorktree", repoDir, path, force }));
    if (!this.dirs.has(path)) throw new Error(`tasktest: worktree がない: ${path.toString()}`);
    this.dirs.drop(path);
    this.heads.delete(path.toString());
    this.headCommits.delete(path.toString());
  }

  // pruneWorktrees はディレクトリが無くなった worktree の登録を消す。
  async pruneWorktrees(repoDir: fspath.Abs): Promise<void> {
    await this.record(call({ method: "PruneWorktrees", repoDir }));
    for (const [p, h] of this.heads) {
      if (h.repoDir.equals(repoDir) && !this.dirs.present.has(p)) {
        this.heads.delete(p);
        this.headCommits.delete(p);
      }
    }
  }

  // deleteBranchIfMerged はいつも取り込み済みとして消す。無ければ false、worktree で使っていれば本物と同じく投げる。
  async deleteBranchIfMerged(repoDir: fspath.Abs, b: branch.Name): Promise<boolean> {
    await this.record(call({ method: "DeleteBranchIfMerged", repoDir, branch: b }));
    return this.dropBranch(repoDir, b);
  }

  async deleteBranch(repoDir: fspath.Abs, b: branch.Name): Promise<void> {
    await this.record(call({ method: "DeleteBranch", repoDir, branch: b }));
    this.dropBranch(repoDir, b);
  }

  // dropBranch は b を消し、消したかを返す。無ければ false、worktree で使っていれば本物の git と同じく投げる。
  private dropBranch(repoDir: fspath.Abs, b: branch.Name): boolean {
    const key = refKey({ repoDir, branch: b });
    if (!this.branches.has(key)) return false;
    for (const [p, h] of this.heads) {
      if (h.branch !== undefined && refKey({ repoDir: h.repoDir, branch: h.branch }) === key) {
        throw new Error(`tasktest: ブランチ ${b.toString()} は worktree ${p} で使っている`);
      }
    }
    this.branches.delete(key);
    return true;
  }
}

// Stopper は task の Stopper のフェイク。
export class Stopper implements TaskStopper {
  readonly stopped: agent.ID[] = [];
  readonly retired: agent.ID[] = [];
  readonly reinstated: agent.ID[] = [];
  // retireErrs は retire が ID ごとに投げるエラー(止めるのに失敗した、を再現する。キーは toString())。
  readonly retireErrs = new Map<string, unknown>();
  // busy は作業中のエージェント(キーは toString())。retireIdle は止めずに false を返す。
  readonly busy = new Set<string>();
  // onStop は止めるとき(stop と retire)に呼ぶ(止まる直前にエージェントがファイルを書いた、を再現する)。
  onStop: ((id: agent.ID) => void) | undefined;

  async stop(id: agent.ID): Promise<void> {
    this.stopped.push(id);
    this.onStop?.(id);
  }

  async retire(id: agent.ID): Promise<void> {
    this.retired.push(id);
    this.onStop?.(id);
    const err = this.retireErrs.get(id.toString());
    if (err !== undefined) throw err;
  }

  async retireIdle(id: agent.ID): Promise<boolean> {
    if (this.busy.has(id.toString())) return false;
    await this.retire(id);
    return true;
  }

  async reinstate(id: agent.ID): Promise<void> {
    this.reinstated.push(id);
  }
}

// Sender は Sender のフェイク。送った宛先と文を覚える。err があれば、覚えずに投げる。
export class Sender implements TaskSender {
  readonly sent: { id: agent.ID; text: string }[] = [];
  err: unknown;

  async send(id: agent.ID, text: string): Promise<void> {
    if (this.err !== undefined) throw this.err;
    this.sent.push({ id, text });
  }
}

// SpecReviews は SpecReviews のフェイク。切り替えたワークスペースを返すだけで、保存はしない。
export class SpecReviews implements TaskSpecReviews {
  private readonly items: readonly workspace.Workspace[];

  constructor(items: readonly workspace.Workspace[]) {
    this.items = items;
  }

  async setSpecReview(name: workspace.Name, on: boolean): Promise<workspace.Workspace> {
    const w = this.items.find((it) => it.name.equals(name));
    if (w === undefined) throw new NotFoundError(`workspace ${name.toString()}`);
    return workspace.withSpecReview(w, on);
  }
}

// Timeline は AgentDataDeleter のフェイク。
export class Timeline implements AgentDataDeleter {
  readonly deleted: agent.ID[] = [];

  async delete(id: agent.ID): Promise<void> {
    this.deleted.push(id);
  }
}

// Outbox は AgentDataDeleter のフェイク。
export class Outbox implements AgentDataDeleter {
  readonly deleted: agent.ID[] = [];

  async delete(id: agent.ID): Promise<void> {
    this.deleted.push(id);
  }
}

// Contexts は AgentDataDeleter のフェイク。
export class Contexts implements AgentDataDeleter {
  readonly deleted: agent.ID[] = [];

  async delete(id: agent.ID): Promise<void> {
    this.deleted.push(id);
  }
}

// Attachments は消したエージェントを覚えるだけの、添付の置き場所のフェイク。
export class Attachments implements AgentDataDeleter {
  readonly deleted: agent.ID[] = [];

  async delete(id: agent.ID): Promise<void> {
    this.deleted.push(id);
  }
}

// HostGit は task の HostGit のフェイク。呼ばれた順に calls に残し、outgoing と skippedFiles を返すか、err を投げる。
export class HostGit implements TaskHostGit {
  readonly calls: string[] = [];
  readonly places: Place[] = [];
  outgoing: task.Outgoing = {
    sha: "a".repeat(40),
    remote: undefined,
    seen: undefined,
    defaultBranch: "main",
    unsigned: [],
    foreign: [],
    unsignedTag: false,
    stale: false,
    prePush: undefined,
  };
  kept: readonly string[] = []; // inspectRef に渡された、消してはいけないブランチ
  foundRef: task.FoundRef = {
    sha: "a".repeat(40),
    inUse: [],
    aimed: [],
    same: [],
    origin: { kind: "answered", defaultBranch: "main", merged: true, stale: false },
  };
  skippedFiles: string[] = [];
  sameOrigin: fspath.Abs[] = []; // clones の結果
  err: unknown; // push と fetch と deleteRef が投げるエラー
  // 呼び出しの途中で待たせる(順番の決まりを確かめるとき)。
  wait: (() => Promise<void>) | undefined;

  async inspect(p: Place, target: task.PushTarget): Promise<task.Outgoing> {
    this.places.push(p);
    this.calls.push(`inspect ${target.kind} ${target.name.toString()}`);
    await this.wait?.();
    return this.outgoing;
  }

  async clones(_repoDir: fspath.Abs, others: readonly fspath.Abs[]): Promise<fspath.Abs[]> {
    return others.filter((d) => this.sameOrigin.some((x) => x.equals(d)));
  }

  async push(_p: Place, target: task.PushTarget, sha: string, lease: string | undefined): Promise<void> {
    this.calls.push(`push ${target.name.toString()} ${sha.slice(0, 4)} ${lease?.slice(0, 4) ?? "-"}`);
    if (this.err !== undefined) throw this.err;
  }

  async fetch(p: Place, remote: string): Promise<void> {
    this.places.push(p);
    this.calls.push(`fetch ${remote}`);
    if (this.err !== undefined) throw this.err;
  }

  async inspectRef(p: Place, target: task.LocalRef, kept: readonly string[], force: boolean): Promise<task.FoundRef> {
    this.kept = kept;
    this.places.push(p);
    this.calls.push(`inspectRef ${target.kind} ${target.name.toString()}${force ? " force" : ""}`);
    await this.wait?.();
    return this.foundRef;
  }

  async deleteRef(_p: Place, target: task.LocalRef, sha: string): Promise<void> {
    this.calls.push(`deleteRef ${target.kind} ${target.name.toString()} ${sha.slice(0, 4)}`);
    if (this.err !== undefined) throw this.err;
  }

  async skipped(): Promise<string[]> {
    return this.skippedFiles;
  }
}
