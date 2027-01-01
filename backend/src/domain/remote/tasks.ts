// つないだ相手に渡すタスクの一覧。
// パス、リポ、ブランチ、モデル、セッション、アーカイブしたタスクは渡さないので、項目は 1 つずつ選んで詰める。
// 集約を丸ごと写してから消す作りや spread は、項目が増えたときに漏れるので使わない。
import type * as agent from "../agent/agent";
import { ConflictError, ValidationError } from "../errors";
import type * as task from "../task/task";
import * as workspace from "../workspace/workspace";
import { visibleText } from "./protocol";

// 届いた名前を切る長さ(コードポイント)。
const maxLabelLength = 200;
// 届いた一覧のタスクの上限。多すぎる一覧を描くと画面が固まる。
const maxTasks = 2_000;
// 届いた ID の長さの上限(UTF-16)。
const maxIDLength = 128;

export type SharedAgent = {
  readonly id: string;
  readonly role: agent.Role;
  // unknown は、この版の知らない状態
  readonly status: agent.Status | "unknown";
  readonly closed: boolean;
  // 名前と表示名は、渡さない版の相手から届いた一覧には無い
  readonly name?: string;
  readonly title?: string;
};

export type SharedTask = {
  readonly id: string;
  readonly title: string;
  readonly agents: readonly SharedAgent[];
};

export type SharedWorkspace = {
  readonly title: string;
  readonly tasks: readonly SharedTask[];
};

// ワークスペースの順に、アーカイブしていないタスクを詰める。エージェントはリードがいれば先頭。
export function shareTasks(
  workspaces: readonly workspace.Workspace[],
  tasks: readonly task.Task[],
  status: (id: agent.ID) => agent.Status,
): SharedWorkspace[] {
  const shareAgent = (a: agent.Member): SharedAgent => ({
    id: a.id.toString(),
    role: a.role,
    status: status(a.id),
    closed: a.role === "agent" && a.closed,
    name: a.name.toString(),
    title: a.displayName(),
  });
  return workspaces.map((w) => ({
    title: workspace.displayName(w),
    tasks: tasks
      .filter((t) => !t.archived && t.workspace.equals(w.name))
      .map((t) => ({ id: t.id.toString(), title: t.displayName(), agents: t.members().map(shareAgent) })),
  }));
}

// 相手が会話を頼めるエージェント。アーカイブしていないタスクのメンバーだけ。
export function openAgent(tasks: readonly task.Task[], id: string): agent.ID | undefined {
  return tasks
    .filter((t) => !t.archived)
    .flatMap((t) => t.members())
    .find((a) => a.id.toString() === id)?.id;
}

export function formatTasks(ws: readonly SharedWorkspace[]): string {
  return JSON.stringify(ws);
}

// 届いた一覧を読む。知らない項目は落とし、形が違えば ValidationError、タスクが多すぎれば ConflictError
// (文にも cause にも中身を入れない)。
export function parseTasks(text: string): SharedWorkspace[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON.parse のエラーの文は入力を含むので、cause にしない
    throw malformed();
  }
  let count = 0;
  return list(value).map((w) => {
    const { title, tasks } = record(w);
    const items = list(tasks);
    count += items.length;
    if (count > maxTasks) throw new ConflictError("タスクが多すぎて表示できません");
    return { title: label(title), tasks: items.map(parseTask) };
  });
}

function parseTask(value: unknown): SharedTask {
  const { id, title, agents } = record(value);
  return { id: sharedID(id), title: label(title), agents: list(agents).map(parseAgent) };
}

function parseAgent(value: unknown): SharedAgent {
  const { id, role, status, closed = false, name, title } = record(value);
  if (typeof closed !== "boolean") throw malformed();
  return {
    id: sharedID(id),
    // 新しい版が足した役割は、ふつうのエージェントとして出す
    role: string(role) === "lead" ? "lead" : "agent",
    status: parseStatus(string(status)),
    closed,
    ...(name === undefined ? {} : { name: label(name) }),
    ...(title === undefined ? {} : { title: label(title) }),
  };
}

// Record にして、状態が増えたら型で気づけるようにする
const statuses: Record<agent.Status, true> = {
  stopped: true,
  starting: true,
  idle: true,
  working: true,
  waiting: true,
};

function parseStatus(raw: string): agent.Status | "unknown" {
  return Object.hasOwn(statuses, raw) ? (raw as agent.Status) : "unknown";
}

function malformed(): ValidationError {
  return new ValidationError("受け取ったタスクの一覧の形が正しくありません");
}

function record(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw malformed();
  return v as Record<string, unknown>;
}

function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw malformed();
  return v;
}

function string(v: unknown): string {
  if (typeof v !== "string") throw malformed();
  return v;
}

// ID は相手への頼みに使うので、変えずに持つ。
function sharedID(v: unknown): string {
  const id = string(v);
  if (id === "" || id.length > maxIDLength) throw malformed();
  return id;
}

function label(v: unknown): string {
  return visibleText(string(v), maxLabelLength);
}
