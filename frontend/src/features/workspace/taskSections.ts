import type { AgentView, GroupView, TaskView, WorkspaceView } from "../../api/client";
import { leadOf } from "./lastSeen";
import { taskActivity } from "./taskStatus";
import { waitingCount } from "./workspaceOrder";

// group が null のまとまりは未分類
export type GroupSection = { group: GroupView | null; tasks: TaskView[] };

// グループの順に並べ、未分類を最後にする。一覧に無いグループを指すタスクは未分類に出す
export function groupSections(w: WorkspaceView): GroupSection[] {
  const known = new Set(w.groups.map((g) => g.id));
  const ungrouped = w.tasks.filter((t) => !known.has(t.groupId));
  const sections: GroupSection[] = w.groups.map((group) => ({
    group,
    tasks: w.tasks.filter((t) => t.groupId === group.id),
  }));
  if (w.groups.length === 0 || ungrouped.length > 0) sections.push({ group: null, tasks: ungrouped });
  return sections;
}

const active = (a: AgentView) => a.status === "starting" || a.status === "working" || a.status === "waiting";

// タスクの下に並べる行。リードのいないタスクは、タスクの行が唯一のエージェントを表すので何も並べない
export function visibleAgents(
  task: TaskView,
  selected: boolean,
): { lead: AgentView | null; open: AgentView[]; closed: AgentView[] } {
  const lead = leadOf(task);
  if (lead?.role !== "lead") return { lead: null, open: [], closed: [] };
  const members = task.agents.filter((a) => a !== lead);
  return {
    lead: active(lead) ? lead : null,
    open: members.filter((a) => !a.closed && (selected || active(a))),
    closed: selected ? members.filter((a) => a.closed) : [],
  };
}

export type Badge = { kind: "attention"; waiting: number; done: number } | { kind: "working"; count: number } | null;

// たたんだ行の件数。対応待ちはエージェントを、完了と作業中はタスクを数える
export function collapsedBadge(tasks: TaskView[], doneTaskIds: string[]): Badge {
  const waiting = tasks.reduce((sum, t) => sum + waitingCount(t), 0);
  const done = tasks.filter((t) => taskActivity(t) === "idle" && doneTaskIds.includes(t.id)).length;
  if (waiting > 0 || done > 0) return { kind: "attention", waiting, done };
  const working = tasks.filter((t) => taskActivity(t) === "working").length;
  return working > 0 ? { kind: "working", count: working } : null;
}

export const matches = (text: string, query: string) => text.toLowerCase().includes(query.trim().toLowerCase());
