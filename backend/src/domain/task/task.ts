// タスク(1 つの作業のために集めたエージェント)の集約。
// ブランチ・置き場所・宛先・エージェントの追加などの決まりは、Task を最初の引数に取る関数として branch.ts などに置き、ここから出し直す。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { NotFoundError, quote, ValidationError, ConflictError } from "../errors";
import * as fspath from "../fspath/fspath";
import { newUUIDv7, parseUUID } from "../id";
import * as model from "../model/model";
import type * as workspace from "../workspace/workspace";
import { requireReachable } from "./agentclose";
import { type Checkout, inUse } from "./checkout";
import type { Unreadable } from "./close";
import { type Name, newName } from "./name";
import type { Title } from "./title";

// task.newName や task.planCheckouts のように呼べるようにする
export { closableNamed, closeAgent, isAgentClosed, reopenAgent, requireReachable } from "./agentclose";
export { closedAgents, isDisposable, overflowing, type Remains, removeAgent } from "./agentdelete";
export { giveBranch, giveCheckoutBranch, repoDirs, resolveBranch, unbranched, withBranch } from "./branch";
export {
  addCheckouts,
  type Checkout,
  findCheckout,
  inUse,
  leadCheckouts,
  type Pick,
  planAdded,
  planCheckouts,
} from "./checkout";
export { requireNoTasksIn, type Unreadable, unreadableName } from "./close";
export { execDir } from "./exec";
export { type LaunchTarget, launchTarget, launchTargets } from "./launch";
export { migrateSolo } from "./migrate";
export { Name, newName } from "./name";
export { branchedWorktree, branchedWorktrees, type OwnedWorktree } from "./outcome";
export { recipient, requireAgent, requireLead, userCopyTo } from "./route";
export { addAgent, maxAgents, planSpawn, requireSpawnable, type SpawnPlan } from "./spawn";
export { parseTitle, Title } from "./title";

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

// 保存された進め方を検証して戻す。前の名前 orchestrated は lead にする(前の版の保存データのため)。
export function parseMode(raw: string): Mode {
  switch (raw) {
    case "solo":
    case "lead":
      return raw;
    case "orchestrated":
      return "lead";
  }
  throw new ValidationError(`タスクの進め方 ${quote(raw)} が正しくありません`);
}

// Task の組み立てに使う値。ブランチと表示名は省けば「無い」、配列は省けば空、選択は省けば既定。
export type TaskInit = {
  readonly id: ID;
  readonly workspace: workspace.Name;
  readonly name: Name;
  readonly branch?: branch.Name;
  readonly title?: Title;
  readonly dir: fspath.Abs;
  readonly mode: Mode;
  readonly lead?: agent.Lead;
  readonly agents?: readonly agent.Agent[];
  readonly checkouts?: readonly Checkout[];
  readonly spawnChoice?: model.SpawnChoice;
  readonly archived?: boolean;
  readonly retired?: readonly agent.Name[];
  readonly group?: workspace.GroupID | undefined;
};

export class Task {
  readonly id: ID;
  readonly workspace: workspace.Name;
  readonly name: Name;
  // タスクのブランチ名。まだ決まっていなければ undefined。
  readonly branch: branch.Name | undefined;
  // 表示名。付けていなければ undefined で、表示には displayName を使う。
  readonly title: Title | undefined;
  readonly dir: fspath.Abs;
  readonly mode: Mode;
  // リード。ソロのタスクでは undefined。
  readonly lead: agent.Lead | undefined;
  // エージェントだけを持つ(リードは入れない)。
  readonly agents: readonly agent.Agent[];
  // 選んだリポごとの置き場所。ソロのタスクは持たない。
  readonly checkouts: readonly Checkout[];
  // これから作るエージェントが使う AI、モデル、エフォート。今いるメンバーは自分の choice を持つ。
  readonly spawnChoice: model.SpawnChoice;
  // アーカイブしたか。worktree も記録も残したまま、一覧から外してエージェントを動かさない。
  readonly archived: boolean;
  // 消したエージェントの名前。新しいエージェントに使わない。
  readonly retired: readonly agent.Name[];
  readonly group: workspace.GroupID | undefined;

  constructor(init: TaskInit) {
    this.id = init.id;
    this.workspace = init.workspace;
    this.name = init.name;
    this.branch = init.branch;
    this.title = init.title;
    this.dir = init.dir;
    this.mode = init.mode;
    this.lead = init.lead;
    this.agents = init.agents ?? [];
    this.checkouts = init.checkouts ?? [];
    this.spawnChoice = init.spawnChoice ?? model.defaultChoice;
    this.archived = init.archived ?? false;
    this.retired = init.retired ?? [];
    this.group = init.group;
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
      spawnChoice: this.spawnChoice,
      archived: this.archived,
      retired: this.retired,
      group: this.group,
      ...changes,
    });
  }

  // 表示名を title にしたコピーを返す。undefined なら「付けていない」に戻る。
  rename(title: Title | undefined): Task {
    return this.with({ title });
  }

  // 所属するグループだけを変えたコピーを返す。undefined なら未分類に戻す。
  moveTo(group: workspace.GroupID | undefined): Task {
    return this.with({ group });
  }

  // id のメンバー(リードを含む)の選択を choice にしたコピーを返す。ほかのメンバーは変えない。なければ NotFoundError。
  choose(id: agent.ID, choice: model.Choice): Task {
    return this.replaceAgent(this.agent(id).withChoice(choice));
  }

  // これから作るエージェントの選択を choice にしたコピーを返す。今いるメンバーは変えない。
  chooseSpawn(choice: model.SpawnChoice): Task {
    return this.with({ spawnChoice: choice });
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
    return (this.title ?? this.name).toString();
  }

  // リードのいるタスクなら、そのリードを返す。
  // (オーケストレートされたタスクかと、リードを持っているかを、ここで両方確かめる)
  // branch.ts などから使うので公開している。
  leadIfAny(): agent.Lead | undefined {
    return this.mode === "lead" ? this.lead : undefined;
  }

  // id がこのタスクのリードかを返す。ソロのタスクには当たらない。
  // branch.ts などから使うので公開している。
  isLead(id: agent.ID): boolean {
    const o = this.leadIfAny();
    return o !== undefined && o.id.equals(id);
  }

  // リード(いれば先頭)とエージェントを返す。
  members(): readonly agent.Member[] {
    const o = this.leadIfAny();
    if (o === undefined) {
      return [...this.agents];
    }
    return [o, ...this.agents];
  }

  // agents の中の id の位置。無ければ -1。
  // route.ts などから使うので公開している。
  index(id: agent.ID): number {
    return this.agents.findIndex((a) => a.id.equals(id));
  }

  // ID のエージェント(リードを含む)を返す。なければ NotFoundError。
  agent(id: agent.ID): agent.Member {
    const o = this.leadIfAny();
    if (o !== undefined && o.id.equals(id)) {
      return o;
    }
    const a = this.agents[this.index(id)];
    if (a === undefined) {
      throw new NotFoundError(`agent ${id.toString()}`);
    }
    return a;
  }

  // 同じ ID のエージェント(リードを含む)を置き換えたコピーを返す。元の Task は変えない。
  replaceAgent(a: agent.Member): Task {
    if (a.role === "lead") {
      if (!this.isLead(a.id)) throw new NotFoundError(`agent ${a.id.toString()}`);
      return this.with({ lead: a });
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
    return this.replaceAgent(a.with({ approval: "approved" }));
  }

  // 名前のエージェントの spec がまだ承認待ちかを返す。名前の扱いは approve と同じ。
  awaitingApproval(name: agent.Name): boolean {
    return this.agentNamed(name).approval !== "approved";
  }

  // 承認待ちのエージェントを全部承認済みにしたコピーを返す。リードは変えない。
  approveAll(): Task {
    return this.with({ agents: this.agents.map((a) => a.with({ approval: "approved" })) });
  }

  // spec が承認待ちのエージェントがいるかを返す。
  awaitingAny(): boolean {
    return this.agents.some((a) => a.approval !== "approved");
  }

  // spec を承認する相手を名前で返す。リードの名前(前の名前を含む)と閉じたエージェントは ConflictError、居なければ NotFoundError。
  private agentNamed(name: agent.Name): agent.Agent {
    if (agent.isLeadName(name)) {
      throw new ConflictError("リードの spec は承認しません");
    }
    const a = this.agents.find((x) => x.name.equals(name));
    if (a === undefined) {
      throw new NotFoundError(`エージェント ${name.toString()} はいません`);
    }
    requireReachable(this, a.id);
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
      if (!inUse(this, c)) {
        ws.push({ name: c.name, dir: c.worktree, repoDir: c.repoDir, branch: c.branch });
      }
    }
    return ws;
  }

  // エージェントの worktree を agents の順に返す。
  agentWorktrees(): readonly fspath.Abs[] {
    return this.agents.map((a) => a.worktree);
  }

  // 閉じる前に知らせる worktree(clean でないか、中身のあるサブモジュールがある)を worktrees の順に返す。
  // d は worktree のディレクトリごとの状況で、キーは fspath.Abs の toString()。
  blockers(d: ReadonlyMap<string, Dirtiness>): readonly Blocker[] {
    const blockers: Blocker[] = [];
    for (const w of this.worktrees()) {
      const dirt = d.get(w.dir.toString()) ?? zeroDirtiness;
      if (!dirt.isClean() || dirt.submodules) {
        blockers.push({ name: w.name, worktree: w.dir, dirtiness: dirt });
      }
    }
    return blockers;
  }

  // clean でない worktree があれば ConflictError を投げる。d のキーは fspath.Abs の toString()。
  requireClosable(d: ReadonlyMap<string, Dirtiness>): void {
    const blockers = this.blockers(d).filter((b) => !b.dirtiness.isClean());
    const first = blockers[0];
    if (first === undefined) return;
    throw new ConflictError(
      `未コミットか未 push の変更がある worktree が ${blockers.length} 個あります（最初: ${first.name.toString()}）`,
    );
  }
}

// タスクのディレクトリ <ws.dir>/tasks/<name.dirName()> を返す。
export function dirFor(ws: workspace.Workspace, name: Name): fspath.Abs {
  return ws.dir.join("tasks", name.dirName());
}

// 読めないタスクのディレクトリを返す。記録のパスが使えなければ、ws のタスクに限り、作ったときの名前から割り出す。
// どちらもできなければ undefined。
export function unreadableDir(u: Unreadable, ws: workspace.Workspace): fspath.Abs | undefined {
  return (
    validOrNone(() => (u.dir === undefined ? undefined : fspath.newAbs(u.dir))) ??
    validOrNone(() =>
      u.name === undefined || u.workspace !== ws.name.toString() ? undefined : dirFor(ws, newName(u.name)),
    )
  );
}

function validOrNone<T>(f: () => T | undefined): T | undefined {
  try {
    return f();
  } catch (e) {
    if (e instanceof ValidationError) return undefined;
    throw e;
  }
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
  lead: agent.Lead,
  cs: readonly Checkout[],
): Task {
  return new Task({
    id,
    workspace: ws.name,
    name,
    dir: dirFor(ws, name),
    mode: "lead",
    lead,
    agents: [],
    checkouts: cs,
  });
}

// worktree の未コミット・未 push の状況(git との間の生の値)。省いたものはゼロ値。
export class Dirtiness {
  readonly uncommitted: readonly string[];
  readonly unpushed: number;

  // 中身のあるサブモジュールがある。その中の変更は確かめていない(isClean には入れない)。
  readonly submodules: boolean;

  constructor(init: { uncommitted?: readonly string[]; unpushed?: number; submodules?: boolean }) {
    this.uncommitted = init.uncommitted ?? [];
    this.unpushed = init.unpushed ?? 0;
    this.submodules = init.submodules ?? false;
  }

  isClean(): boolean {
    return this.uncommitted.length === 0 && this.unpushed === 0;
  }
}

// Map に無い worktree の状況(ゼロ値)。
const zeroDirtiness = new Dirtiness({});

// タスクを閉じる前に調べる作業場所。branch はまだブランチの無いエージェントと、
// リードがブランチを切っていない、誰も使っていないチェックアウトでは undefined(detached)。
export type Worktree = {
  readonly name: agent.Name;
  readonly dir: fspath.Abs;
  readonly repoDir: fspath.Abs;
  readonly branch: branch.Name | undefined;
};

// タスクを閉じるのを妨げる worktree。
export type Blocker = {
  readonly name: agent.Name;
  readonly worktree: fspath.Abs;
  readonly dirtiness: Dirtiness;
};
