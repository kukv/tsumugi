// worktree ごとに動くエージェントの値と集約。
import type * as branch from "../branch/branch";
import { ConflictError, quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { newUUIDv7, parseUUID, uuidV7Time } from "../id";
import * as model from "../model/model";
import type * as repo from "../repo/repo";
import * as timeline from "../timeline/timeline";
import type { Title } from "./title";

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

// claude CLI が振るセッション ID。まだ無いことは undefined で表す。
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

// エージェントの状態。
export type Status = "stopped" | "starting" | "idle" | "working" | "waiting";

// claude のプロセスが動いている状態(starting, idle, working, waiting)かを返す。
export function isRunning(s: Status): boolean {
  return s === "starting" || s === "idle" || s === "working" || s === "waiting";
}

// 手が空いている(作業中でも返事待ちでもない)かを返す。
export function isIdle(s: Status): boolean {
  return s === "idle" || s === "stopped";
}

// エージェントの役割。
export type Role = "agent" | "lead";

// 保存された役割を検証して戻す。空は agent（役割を持たない前段の state.json のため）。
// 前の名前 orchestrator は lead にする(前の版の保存データのため)。
export function parseRole(raw: string): Role {
  switch (raw) {
    case "":
      return "agent";
    case "agent":
    case "lead":
      return raw;
    case "orchestrator":
      return "lead";
  }
  throw new ValidationError(`エージェントの役割 ${quote(raw)} が正しくありません`);
}

// エージェントの spec の承認の状態。
export type Approval = "pending" | "approved";

// initialApproval はエージェントを作るときの承認の状態。作るリードのセッションが承認を求める(review)なら承認待ちで作る。
export function initialApproval(review: boolean): Approval {
  return review ? "pending" : "approved";
}

// Agent の組み立てに使う値。approval を省けば承認済み、title を省けば「付けていない」、closed を省けば閉じていない、choice を省けば既定。
export type AgentInit = {
  readonly id: ID;
  readonly name: Name;
  readonly title?: Title;
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name | undefined;
  readonly base: branch.Name;
  readonly session?: SessionID;
  readonly approval?: Approval;
  readonly closed?: boolean;
  readonly closedAt?: Date | undefined;
  readonly choice?: model.Choice;
};

// 1 つの worktree で動くエージェント。
export class Agent {
  readonly role = "agent";
  readonly id: ID;
  // 宛先と worktree のディレクトリの名前。
  readonly name: Name;
  // 画面に出す名前。付けていなければ undefined で、表示には displayName を使う。
  readonly title: Title | undefined;
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs; // リポジトリの本体
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name | undefined; // まだ切っていなければ undefined
  readonly base: branch.Name; // デフォルトブランチ
  readonly approval: Approval;
  // 作業が終わって閉じたか。worktree も記録も残したまま、動かさず、上限にも数えない。
  readonly closed: boolean;
  // 閉じた時刻。閉じていないか、時刻を残さない前の版で閉じたなら undefined。
  readonly closedAt: Date | undefined;
  // 選んだ AI、モデル、エフォート。このエージェントだけに効く。
  readonly choice: model.Choice;

  private readonly sessionID: SessionID | undefined;

  constructor(init: AgentInit) {
    this.id = init.id;
    this.name = init.name;
    this.title = init.title;
    this.repo = init.repo;
    this.repoDir = init.repoDir;
    this.worktree = init.worktree;
    this.branch = init.branch;
    this.base = init.base;
    this.sessionID = init.session;
    this.approval = init.approval ?? "approved";
    this.closed = init.closed ?? false;
    this.closedAt = init.closedAt;
    this.choice = init.choice ?? model.defaultChoice;
  }

  // セッション ID を返す。まだ無ければ undefined。
  session(): SessionID | undefined {
    return this.sessionID;
  }

  // 画面に出す名前を返す。表示名を付けていなければ名前。
  displayName(): string {
    return (this.title ?? this.name).toString();
  }

  // changes のフィールドを差し替えたコピーを返す。元の Agent は変えない。
  with(changes: Partial<AgentInit>): Agent {
    return new Agent({
      id: this.id,
      name: this.name,
      title: this.title,
      repo: this.repo,
      repoDir: this.repoDir,
      worktree: this.worktree,
      branch: this.branch,
      base: this.base,
      session: this.sessionID,
      approval: this.approval,
      closed: this.closed,
      closedAt: this.closedAt,
      choice: this.choice,
      ...changes,
    });
  }

  // セッション ID を持つコピーを返す(undefined なら「まだ無い」に戻す)。元の値は変えない。
  withSession(s: SessionID | undefined): Agent {
    return this.with({ session: s });
  }

  // 選択を choice にしたコピーを返す。元の値は変えない。
  withChoice(choice: model.Choice): Agent {
    return this.with({ choice });
  }

  // spec の承認の状態を持つコピーを返す。元の値は変えない。
  withApproval(a: Approval): Agent {
    return this.with({ approval: a });
  }
}

// タスクのディレクトリで動く、タスクのリード。リポ・ブランチ・表示名・spec の承認は持たない。
export class Lead {
  readonly role = "lead";
  readonly id: ID;
  readonly name: Name;
  readonly worktree: fspath.Abs; // タスクのディレクトリ
  // 選んだ AI、モデル、エフォート。リードだけに効く。
  readonly choice: model.Choice;

  private readonly sessionID: SessionID | undefined;

  constructor(init: {
    readonly id: ID;
    readonly worktree: fspath.Abs;
    readonly session?: SessionID;
    readonly choice?: model.Choice;
  }) {
    this.id = init.id;
    this.name = leadName();
    this.worktree = init.worktree;
    this.choice = init.choice ?? model.defaultChoice;
    this.sessionID = init.session;
  }

  // セッション ID を返す。まだ無ければ undefined。
  session(): SessionID | undefined {
    return this.sessionID;
  }

  // 画面に出す名前を返す。
  displayName(): string {
    return this.name.toString();
  }

  // セッション ID を持つコピーを返す(undefined なら「まだ無い」に戻す)。元の値は変えない。
  withSession(s: SessionID | undefined): Lead {
    return new Lead({ id: this.id, worktree: this.worktree, session: s, choice: this.choice });
  }

  // 選択を choice にしたコピーを返す。元の値は変えない。
  withChoice(choice: model.Choice): Lead {
    return new Lead({ id: this.id, worktree: this.worktree, session: this.sessionID, choice });
  }
}

// タスクで動くもの。role で分ける。
export type Member = Lead | Agent;

// 会話が始まっているか(セッションがあるか、status が動いている)を返す。
export function isStarted(a: Member, status: Status): boolean {
  return a.session() !== undefined || isRunning(status);
}

// 始まった会話の AI を変える choice なら ConflictError を投げる。会話の記録は、始めた AI にしか無いため。
export function requireSameAI(a: Member, status: Status, choice: model.Choice): void {
  if (a.choice.ai !== choice.ai && isStarted(a, status)) {
    throw new ConflictError("始まった会話の AI は変えられません");
  }
}

// エージェントを作る。
export function newAgent(
  id: ID,
  name: Name,
  r: repo.Path,
  repoDir: fspath.Abs,
  worktree: fspath.Abs,
  br: branch.Name | undefined,
  base: branch.Name,
  approval: Approval,
): Agent {
  return new Agent({ id, name, repo: r, repoDir, worktree, branch: br, base, approval });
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

// タスクのディレクトリで動くリードを作る。
export function newLead(id: ID, taskDir: fspath.Abs): Lead {
  return new Lead({ id, worktree: taskDir });
}
