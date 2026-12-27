// worktree ごとに動くエージェントの値と集約。
import * as branch from "../branch/branch";
import { quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import { newUUIDv7, parseUUID, uuidV7Time } from "../id";
import type { Maybe } from "../maybe";
import * as repo from "../repo/repo";
import * as timeline from "../timeline/timeline";
import { type Title, zeroTitle } from "./title";

// transition.ts の関数も agent.next のように呼べるようにする
export * from "./transition";
export * from "./title";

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

  // UUIDv7 に入っている採番の時刻(ミリ秒まで)を返す。
  issuedAt(): Date {
    return uuidV7Time(this.value);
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
    throw new ValidationError(`エージェントの ID ${quote(raw)} が正しくありません`, { cause });
  }
}

let createName: (value: string) => Name;

// エージェント名。[A-Za-z0-9._-]+。
export class Name {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createName = (value) => new Name(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: Name): boolean {
    return this.value === other.value;
  }
}

export function newName(raw: string): Name {
  if (raw === "") {
    throw new ValidationError("エージェントの名前が空です");
  }
  if (!/^[A-Za-z0-9._-]+$/.test(raw)) {
    throw new ValidationError(`エージェントの名前 ${quote(raw)} は使えません`);
  }
  return createName(raw);
}

let createSessionID: (value: string) => SessionID;

// claude CLI が振るセッション ID。空の値(zeroSessionID)は「まだ無い」。
export class SessionID {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createSessionID = (value) => new SessionID(value);
  }

  toString(): string {
    return this.value;
  }

  isZero(): boolean {
    return this.value === "";
  }

  equals(other: SessionID): boolean {
    return this.value === other.value;
  }
}

export function newSessionID(raw: string): SessionID {
  if (raw === "") {
    throw new ValidationError("セッションの ID が空です");
  }
  return createSessionID(raw);
}

// 「まだ無い」の値。
export const zeroSessionID: SessionID = createSessionID("");

// エージェントの状態。
export type Status = "stopped" | "starting" | "idle" | "working" | "waiting";

export const statusStopped: Status = "stopped";
export const statusStarting: Status = "starting";
export const statusIdle: Status = "idle";
export const statusWorking: Status = "working";
export const statusWaiting: Status = "waiting";

export function parseStatus(raw: string): Status {
  switch (raw) {
    case statusStopped:
    case statusStarting:
    case statusIdle:
    case statusWorking:
    case statusWaiting:
      return raw;
  }
  throw new ValidationError(`エージェントの状態 ${quote(raw)} が正しくありません`);
}

export function isStopped(s: Status): boolean {
  return s === statusStopped;
}
export function isStarting(s: Status): boolean {
  return s === statusStarting;
}
export function isIdle(s: Status): boolean {
  return s === statusIdle;
}
export function isWorking(s: Status): boolean {
  return s === statusWorking;
}
export function isWaiting(s: Status): boolean {
  return s === statusWaiting;
}

// claude のプロセスが動いている状態(starting, idle, working, waiting)かを返す。
export function isRunning(s: Status): boolean {
  return isStarting(s) || isIdle(s) || isWorking(s) || isWaiting(s);
}

// エージェントの役割。
export type Role = "agent" | "lead";

export const roleAgent: Role = "agent";
export const roleLead: Role = "lead";

// 保存された役割を検証して戻す。空は roleAgent（役割を持たない前段の state.json のため）。
// 前の名前 orchestrator は roleLead にする(前の版の保存データのため)。
export function parseRole(raw: string): Role {
  switch (raw) {
    case "":
      return roleAgent;
    case roleAgent:
    case roleLead:
      return raw;
    case "orchestrator":
      return roleLead;
  }
  throw new ValidationError(`エージェントの役割 ${quote(raw)} が正しくありません`);
}

export function isAgent(r: Role): boolean {
  return r === roleAgent;
}
export function isLead(r: Role): boolean {
  return r === roleLead;
}

// エージェントの spec の承認の状態。リードは approved で作る。
export type Approval = "pending" | "approved";

export const approvalPending: Approval = "pending";
export const approvalApproved: Approval = "approved";

export function isApproved(a: Approval): boolean {
  return a === approvalApproved;
}

// initialApproval はエージェントを作るときの承認の状態。作るリードのセッションが承認を求める(review)なら承認待ちで作る。
export function initialApproval(review: boolean): Approval {
  return review ? approvalPending : approvalApproved;
}

// Agent の組み立てに使う値。approval を省けば承認済み、title を省けば「付けていない」。
export type AgentInit = {
  readonly id: ID;
  readonly role: Role;
  readonly name: Name;
  readonly title?: Title;
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name;
  readonly session?: SessionID;
  readonly approval?: Approval;
};

// 1 つの worktree で動くエージェント。
export class Agent {
  readonly id: ID;
  readonly role: Role;
  // 宛先と worktree のディレクトリの名前。
  readonly name: Name;
  // 画面に出す名前。付けていなければ空の値で、表示には displayName を使う。
  readonly title: Title;
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs; // リポジトリの本体
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name; // デフォルトブランチ
  readonly approval: Approval;

  private readonly sessionID: SessionID;

  constructor(init: AgentInit) {
    this.id = init.id;
    this.role = init.role;
    this.name = init.name;
    this.title = init.title ?? zeroTitle;
    this.repo = init.repo;
    this.repoDir = init.repoDir;
    this.worktree = init.worktree;
    this.branch = init.branch;
    this.base = init.base;
    this.sessionID = init.session ?? zeroSessionID;
    this.approval = init.approval ?? approvalApproved;
  }

  // セッション ID があれば返す。
  session(): Maybe<SessionID> {
    return this.sessionID.isZero() ? { ok: false } : { ok: true, value: this.sessionID };
  }

  // 画面に出す名前を返す。表示名を付けていなければ名前。
  displayName(): string {
    return this.title.isZero() ? this.name.toString() : this.title.toString();
  }

  // changes のフィールドを差し替えたコピーを返す。元の Agent は変えない。
  with(changes: Partial<AgentInit>): Agent {
    return new Agent({
      id: this.id,
      role: this.role,
      name: this.name,
      title: this.title,
      repo: this.repo,
      repoDir: this.repoDir,
      worktree: this.worktree,
      branch: this.branch,
      base: this.base,
      session: this.sessionID,
      approval: this.approval,
      ...changes,
    });
  }

  // セッション ID を持つコピーを返す。元の値は変えない。
  withSession(s: SessionID): Agent {
    return this.with({ session: s });
  }

  // spec の承認の状態を持つコピーを返す。元の値は変えない。
  withApproval(a: Approval): Agent {
    return this.with({ approval: a });
  }
}

// エージェントを作る。
export function newAgent(
  id: ID,
  name: Name,
  r: repo.Path,
  repoDir: fspath.Abs,
  worktree: fspath.Abs,
  br: branch.Name,
  base: branch.Name,
  approval: Approval,
): Agent {
  return new Agent({ id, role: roleAgent, name, repo: r, repoDir, worktree, branch: br, base, approval });
}

// リードの名前。timeline.fromLead と同じ文字列。
export function leadName(): Name {
  return createName(timeline.fromLead);
}

// リードの前の名前。
export function legacyLeadName(): Name {
  return createName(timeline.fromLegacyLead);
}

// n がリードを指す名前(今の名前か前の名前)かを返す。
export function isLeadName(n: Name): boolean {
  return n.equals(leadName()) || n.equals(legacyLeadName());
}

// タスクのディレクトリで動くリードを作る。リポとブランチは持たない。
export function newLead(id: ID, taskDir: fspath.Abs): Agent {
  return new Agent({
    id,
    role: roleLead,
    name: leadName(),
    repo: repo.zeroPath,
    repoDir: fspath.zeroAbs,
    worktree: taskDir,
    branch: branch.zeroName,
    base: branch.zeroName,
  });
}
