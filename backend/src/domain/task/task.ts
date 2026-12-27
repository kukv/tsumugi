// タスク(1 つの作業のために集めたエージェント)の集約。
// Task のメソッドは、クラスが 1 つのファイルにしか書けないので 1 行で各ファイルの関数に渡し、本体は branch.ts などに置く。
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import { NotFoundError, quote, ValidationError, ConflictError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { newUUIDv7, parseUUID } from "../id";
import type { Maybe } from "../maybe";
import * as model from "../model/model";
import type * as workspace from "../workspace/workspace";
import * as branchImpl from "./branch";
import type { Checkout, Pick } from "./checkout";
import * as checkoutImpl from "./checkout";
import * as migrateImpl from "./migrate";
import type { Name } from "./name";
import type { OwnedWorktree } from "./outcome";
import * as outcomeImpl from "./outcome";
import * as routeImpl from "./route";
import type { SpawnPlan } from "./spawn";
import * as spawnImpl from "./spawn";
import { type Title, zeroTitle } from "./title";

// task.newName や task.planCheckouts のように呼べるようにする
export { type Checkout, type Pick, planCheckouts } from "./checkout";
export { requireNoTasksIn } from "./close";
export { Name, newName } from "./name";
export type { OwnedWorktree } from "./outcome";
export { maxAgents, type SpawnPlan } from "./spawn";
export { newTitle, Title, zeroTitle } from "./title";

// ID のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let createID: (value: string) => ID;

export class ID {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createID = (value) => new ID(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: ID): boolean {
    return this.value === other.value;
  }
}

// UUIDv7 の ID を採番する。
export function newID(): ID {
  return createID(newUUIDv7());
}

export function parseID(raw: string): ID {
  try {
    return createID(parseUUID(raw));
  } catch (cause) {
    throw new ValidationError(`タスクの ID ${quote(raw)} が正しくありません`, { cause });
  }
}

// タスクの進め方。solo は移す前の保存データにだけある(起動のときに migrateSolo でリード付きに移す)。
export type Mode = "solo" | "lead";

export const modeSolo: Mode = "solo";
export const modeLead: Mode = "lead";

// 保存された進め方を検証して戻す。前の名前 orchestrated は modeLead にする(前の版の保存データのため)。
export function parseMode(raw: string): Mode {
  switch (raw) {
    case modeSolo:
    case modeLead:
      return raw;
    case "orchestrated":
      return modeLead;
  }
  throw new ValidationError(`タスクの進め方 ${quote(raw)} が正しくありません`);
}

export function isSolo(m: Mode): boolean {
  return m === modeSolo;
}
export function hasLead(m: Mode): boolean {
  return m === modeLead;
}

// Task の組み立てに使う値。省いたものは空(ブランチと表示名は空の値、配列は空、モデルとエフォートは既定)。
export type TaskInit = {
  readonly id: ID;
  readonly workspace: workspace.Name;
  readonly name: Name;
  readonly branch?: branch.Name;
  readonly title?: Title;
  readonly dir: fspath.Abs;
  readonly mode: Mode;
  readonly lead?: Maybe<agent.Agent>;
  readonly agents?: readonly agent.Agent[];
  readonly checkouts?: readonly Checkout[];
  readonly choice?: model.Choice;
  readonly archived?: boolean;
};

const noLead: Maybe<agent.Agent> = { ok: false };

export class Task {
  readonly id: ID;
  readonly workspace: workspace.Name;
  readonly name: Name;
  // タスクのブランチ名。まだ決まっていなければ空の値。
  readonly branch: branch.Name;
  // 表示名。付けていなければ空の値で、表示には displayName を使う。
  readonly title: Title;
  readonly dir: fspath.Abs;
  readonly mode: Mode;
  // リード。ソロのタスクでは ok が false
  // (agent.ID と agent.Name には空の値が無いので Maybe で持つ)。
  readonly lead: Maybe<agent.Agent>;
  // エージェントだけを持つ(リードは入れない)。
  readonly agents: readonly agent.Agent[];
  // 選んだリポごとの置き場所。ソロのタスクは持たない。
  readonly checkouts: readonly Checkout[];
  // 選んだモデルとエフォート。リードとエージェントの全員に効く。
  readonly choice: model.Choice;
  // アーカイブしたか。worktree も記録も残したまま、一覧から外してエージェントを動かさない。
  readonly archived: boolean;

  constructor(init: TaskInit) {
    this.id = init.id;
    this.workspace = init.workspace;
    this.name = init.name;
    this.branch = init.branch ?? branch.zeroName;
    this.title = init.title ?? zeroTitle;
    this.dir = init.dir;
    this.mode = init.mode;
    this.lead = init.lead ?? noLead;
    this.agents = init.agents ?? [];
    this.checkouts = init.checkouts ?? [];
    this.choice = init.choice ?? model.defaultChoice;
    this.archived = init.archived ?? false;
  }

  // changes のフィールドを差し替えたコピーを返す。元の Task は変えない。
  with(changes: Partial<TaskInit>): Task {
    return new Task({
      id: this.id,
      workspace: this.workspace,
      name: this.name,
      branch: this.branch,
      title: this.title,
      dir: this.dir,
      mode: this.mode,
      lead: this.lead,
      agents: this.agents,
      checkouts: this.checkouts,
      choice: this.choice,
      archived: this.archived,
      ...changes,
    });
  }

  // 表示名を title にしたコピーを返す。zeroTitle なら「付けていない」に戻る。
  rename(title: Title): Task {
    return this.with({ title });
  }

  // モデルとエフォートを choice にしたコピーを返す。
  choose(choice: model.Choice): Task {
    return this.with({ choice });
  }

  // アーカイブしたコピーを返す。
  archive(): Task {
    return this.with({ archived: true });
  }

  // アーカイブから戻したコピーを返す。
  restore(): Task {
    return this.with({ archived: false });
  }

  // アーカイブしていれば ConflictError を投げる。エージェントを動かすか増やす前に呼ぶ。
  requireActive(): void {
    if (this.archived) throw new ConflictError("アーカイブ済みのタスクです");
  }

  // 画面に出す名前を返す。表示名を付けていなければタスク名。
  displayName(): string {
    if (this.title.isZero()) {
      return this.name.toString();
    }
    return this.title.toString();
  }

  isSolo(): boolean {
    return isSolo(this.mode);
  }
  hasLead(): boolean {
    return hasLead(this.mode);
  }

  // リードのいるタスクなら、そのリードを返す。
  // (オーケストレートされたタスクかと、リードを持っているかを、ここで両方確かめる)
  // branch.ts などから使うので公開している。
  leadIfAny(): Maybe<agent.Agent> {
    return this.hasLead() ? this.lead : noLead;
  }

  // id がこのタスクのリードかを返す。ソロのタスクには当たらない。
  // branch.ts などから使うので公開している。
  isLead(id: agent.ID): boolean {
    const o = this.leadIfAny();
    return o.ok && o.value.id.equals(id);
  }

  // リード(いれば先頭)とエージェントを返す。
  members(): readonly agent.Agent[] {
    const o = this.leadIfAny();
    if (!o.ok) {
      return [...this.agents];
    }
    return [o.value, ...this.agents];
  }

  // agents の中の id の位置。無ければ -1。
  // route.ts などから使うので公開している。
  index(id: agent.ID): number {
    return this.agents.findIndex((a) => a.id.equals(id));
  }

  // ID のエージェント(リードを含む)を返す。なければ NotFoundError。
  agent(id: agent.ID): agent.Agent {
    const o = this.leadIfAny();
    if (o.ok && o.value.id.equals(id)) {
      return o.value;
    }
    const a = this.agents[this.index(id)];
    if (a === undefined) {
      throw new NotFoundError(`agent ${id.toString()}`);
    }
    return a;
  }

  // 同じ ID のエージェント(リードを含む)を置き換えたコピーを返す。元の Task は変えない。
  replaceAgent(a: agent.Agent): Task {
    if (this.isLead(a.id)) {
      return this.with({ lead: { ok: true, value: a } });
    }
    const i = this.index(a.id);
    if (i < 0) {
      throw new NotFoundError(`agent ${a.id.toString()}`);
    }
    return this.with({ agents: this.agents.with(i, a) });
  }

  // 名前のエージェントの spec を承認済みにしたコピーを返す。承認済みならそのまま返す。
  // リードの名前(前の名前を含む)は ConflictError、居なければ NotFoundError。
  approve(name: agent.Name): Task {
    const a = this.agentNamed(name);
    return this.replaceAgent(a.with({ approval: agent.approvalApproved }));
  }

  // 名前のエージェントの spec がまだ承認待ちかを返す。名前の扱いは approve と同じ。
  awaitingApproval(name: agent.Name): boolean {
    return !agent.isApproved(this.agentNamed(name).approval);
  }

  // 承認待ちのエージェントを全部承認済みにしたコピーを返す。リードは変えない。
  approveAll(): Task {
    return this.with({ agents: this.agents.map((a) => a.with({ approval: agent.approvalApproved })) });
  }

  // spec が承認待ちのエージェントがいるかを返す。
  awaitingAny(): boolean {
    return this.agents.some((a) => !agent.isApproved(a.approval));
  }

  // 名前のエージェントを返す。リードの名前(前の名前を含む)は ConflictError、居なければ NotFoundError。
  private agentNamed(name: agent.Name): agent.Agent {
    if (agent.isLeadName(name)) {
      throw new ConflictError("リードの spec は承認しません");
    }
    const a = this.agents.find((x) => x.name.equals(name));
    if (a === undefined) {
      throw new NotFoundError(`エージェント ${name.toString()} はいません`);
    }
    return a;
  }

  // エージェントの worktree を agents の順に、続けてどのエージェントも使っていないチェックアウトを返す。
  // リードの作業場所(タスクのディレクトリ)は含めない。
  worktrees(): readonly Worktree[] {
    const ws: Worktree[] = this.agents.map((a) => ({
      name: a.name,
      dir: a.worktree,
      repoDir: a.repoDir,
      branch: a.branch,
    }));
    for (const c of this.checkouts) {
      if (!this.inUse(c)) {
        ws.push({ name: c.name, dir: c.worktree, repoDir: c.repoDir, branch: c.branch });
      }
    }
    return ws;
  }

  // エージェントの worktree を agents の順に返す。
  agentWorktrees(): readonly fspath.Abs[] {
    return this.agents.map((a) => a.worktree);
  }

  // clean でない worktree を worktrees の順に返す。
  // d は worktree のディレクトリごとの状況で、キーは fspath.Abs の toString()。
  blockers(d: ReadonlyMap<string, Dirtiness>): readonly Blocker[] {
    const blockers: Blocker[] = [];
    for (const w of this.worktrees()) {
      const dirt = d.get(w.dir.toString()) ?? zeroDirtiness;
      if (!dirt.isClean()) {
        blockers.push({ name: w.name, worktree: w.dir, dirtiness: dirt });
      }
    }
    return blockers;
  }

  // blockers があれば ConflictError を投げる。d のキーは fspath.Abs の toString()。
  requireClosable(d: ReadonlyMap<string, Dirtiness>): void {
    const blockers = this.blockers(d);
    const first = blockers[0];
    if (first === undefined) return;
    throw new ConflictError(
      `未コミットか未 push の変更がある worktree が ${blockers.length} 個あります（最初: ${first.name.toString()}）`,
    );
  }

  // 以下、本体は各ファイル(branch.ts など)にある。

  // branch.ts
  resolveBranch(proposed: branch.Name): branch.Name {
    return branchImpl.resolveBranch(this, proposed);
  }
  withBranch(b: branch.Name): Task {
    return branchImpl.withBranch(this, b);
  }
  unbranched(id: agent.ID): agent.Agent {
    return branchImpl.unbranched(this, id);
  }
  giveBranch(id: agent.ID, b: branch.Name): Task {
    return branchImpl.giveBranch(this, id, b);
  }
  giveCheckoutBranch(name: agent.Name, b: branch.Name): Task {
    return branchImpl.giveCheckoutBranch(this, name, b);
  }
  repoDirs(): readonly fspath.Abs[] {
    return branchImpl.repoDirs(this);
  }

  // checkout.ts
  planAdded(picks: readonly Pick[]): readonly Checkout[] {
    return checkoutImpl.planAdded(this, picks);
  }
  addCheckouts(cs: readonly Checkout[]): Task {
    return checkoutImpl.addCheckouts(this, cs);
  }
  leadCheckouts(): readonly Checkout[] {
    return checkoutImpl.leadCheckouts(this);
  }
  findCheckout(ref: string): Checkout {
    return checkoutImpl.findCheckout(this, ref);
  }
  // migrate.ts から使うので公開している。
  currentCheckouts(): readonly Checkout[] {
    return checkoutImpl.currentCheckouts(this);
  }
  // spawn.ts から使うので公開している。
  inUse(c: Checkout): boolean {
    return checkoutImpl.inUse(this, c);
  }

  // migrate.ts
  migrateSolo(lead: agent.Agent): Task {
    return migrateImpl.migrateSolo(this, lead);
  }

  // outcome.ts
  branchedWorktrees(): readonly OwnedWorktree[] {
    return outcomeImpl.branchedWorktrees(this);
  }
  branchedWorktree(id: agent.ID, name: agent.Name): OwnedWorktree {
    return outcomeImpl.branchedWorktree(this, id, name);
  }

  // route.ts
  requireLead(caller: agent.ID): void {
    routeImpl.requireLead(this, caller);
  }
  requireAgent(caller: agent.ID): void {
    routeImpl.requireAgent(this, caller);
  }
  recipient(from: agent.ID, to: agent.Name): agent.Agent {
    return routeImpl.recipient(this, from, to);
  }
  userCopyTo(id: agent.ID): Maybe<agent.Agent> {
    return routeImpl.userCopyTo(this, id);
  }

  // spawn.ts
  requireSpawnable(proposed: branch.Name): branch.Name {
    return spawnImpl.requireSpawnable(this, proposed);
  }
  planSpawn(c: Checkout, b: branch.Name, touched: boolean): SpawnPlan {
    return spawnImpl.planSpawn(this, c, b, touched);
  }
  addAgent(a: agent.Agent): Task {
    return spawnImpl.addAgent(this, a);
  }
}

// タスクのディレクトリ <ws.dir>/tasks/<name.dirName()> を返す。
export function dirFor(ws: workspace.Workspace, name: Name): fspath.Abs {
  return ws.dir.join("tasks", name.dirName());
}

// ws が spec の承認を求めないなら、ts のうち ws に属し、承認待ちのエージェントがいるタスクを返す(approveAll で承認済みにするもの)。
// 求めるなら空。
export function approvableIn(ws: workspace.Workspace, ts: readonly Task[]): Task[] {
  if (ws.specReview) return [];
  return ts.filter((t) => t.workspace.equals(ws.name) && t.awaitingAny());
}

// リードと選んだリポの置き場所を持つタスクを作る。エージェントはまだいない。
export function createWithLead(
  id: ID,
  ws: workspace.Workspace,
  name: Name,
  lead: agent.Agent,
  cs: readonly Checkout[],
): Task {
  return new Task({
    id,
    workspace: ws.name,
    name,
    dir: dirFor(ws, name),
    mode: modeLead,
    lead: { ok: true, value: lead },
    agents: [],
    checkouts: cs,
  });
}

// worktree の未コミット・未 push の状況(git との間の生の値)。省いたものはゼロ値。
export class Dirtiness {
  readonly uncommitted: readonly string[];
  readonly unpushed: number;

  constructor(init: { readonly uncommitted?: readonly string[]; readonly unpushed?: number }) {
    this.uncommitted = init.uncommitted ?? [];
    this.unpushed = init.unpushed ?? 0;
  }

  isClean(): boolean {
    return this.uncommitted.length === 0 && this.unpushed === 0;
  }
}

// Map に無い worktree の状況(ゼロ値)。
const zeroDirtiness = new Dirtiness({});

// タスクを閉じる前に調べる作業場所。branch はまだブランチの無いエージェントと、
// リードがブランチを切っていない、誰も使っていないチェックアウトでは空の値(detached)。
export type Worktree = {
  readonly name: agent.Name;
  readonly dir: fspath.Abs;
  readonly repoDir: fspath.Abs;
  readonly branch: branch.Name;
};

// タスクを閉じるのを妨げる worktree。
export type Blocker = {
  readonly name: agent.Name;
  readonly worktree: fspath.Abs;
  readonly dirtiness: Dirtiness;
};
