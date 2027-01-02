import { expect, test } from "vitest";
import type { AgentStatus, TaskView, WorkspaceView } from "../../api/client";
import {
  sampleAgent,
  sampleLead,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { collapsedBadge, filterWorkspaces, groupSections, visibleAgents } from "./taskSections";

const group = (id: string, title: string) => ({ id, title });
const inGroup = (task: TaskView, groupId: string, title = task.title): TaskView => ({
  ...task,
  id: `${groupId}-${title}`,
  groupId,
  title,
});
const ws = (groups: WorkspaceView["groups"], tasks: TaskView[]): WorkspaceView => ({
  ...sampleTree[0],
  groups,
  tasks,
  archivedTasks: [],
});
const shape = (w: WorkspaceView) => groupSections(w).map((s) => [s.group?.title ?? null, s.tasks.map((t) => t.title)]);

test("グループの順に並べて未分類を最後にし、空のグループも残し、無いグループのタスクは未分類にする", () => {
  const w = ws(
    [group("b", "後"), group("a", "先"), group("c", "空")],
    [inGroup(sampleTask, "a", "1"), inGroup(sampleTask, "gone", "2"), inGroup(sampleTask, "b", "3")],
  );
  expect(shape(w)).toEqual([
    ["後", ["3"]],
    ["先", ["1"]],
    ["空", []],
    [null, ["2"]],
  ]);
});

test("グループがあって未分類のタスクが無ければ、未分類は返さない", () => {
  expect(shape(ws([group("a", "先")], [inGroup(sampleTask, "a", "1")]))).toEqual([["先", ["1"]]]);
});

test("グループが無ければ、全部を見出しの無いまとまりで返す", () => {
  expect(shape(ws([], [inGroup(sampleTask, "", "1")]))).toEqual([[null, ["1"]]]);
});

const withStatuses = (lead: AgentStatus, idle: AgentStatus, closed: boolean): TaskView => ({
  ...sampleTeamTask,
  agents: [
    { ...sampleLead, status: lead },
    { ...sampleTeamAgent, id: "a", status: "waiting" },
    { ...sampleTeamAgent, id: "b", status: idle },
    { ...sampleTeamAgent, id: "c", status: "stopped", closed },
  ],
});
const ids = (v: ReturnType<typeof visibleAgents>) => [
  v.lead?.id ?? null,
  v.open.map((a) => a.id),
  v.closed.map((a) => a.id),
];

test("選んでいないタスクは、動いているリードとエージェントだけを返す", () => {
  expect(ids(visibleAgents(withStatuses("working", "idle", true), false))).toEqual([sampleLead.id, ["a"], []]);
});

test("選んでいるタスクは、待機中と停止中とクローズ済みも返す。リードは動いているときだけ", () => {
  expect(ids(visibleAgents(withStatuses("idle", "idle", true), true))).toEqual([null, ["a", "b"], ["c"]]);
});

test("リードのいないタスクは、エージェントの行を返さない", () => {
  expect(ids(visibleAgents({ ...sampleTask, agents: [sampleAgent] }, true))).toEqual([null, [], []]);
});

const task = (id: string, ...statuses: AgentStatus[]): TaskView => ({
  ...sampleTeamTask,
  id,
  agents: statuses.map((status, i) => ({ ...sampleTeamAgent, id: `${id}-${i}`, status })),
});

test.each<[string, TaskView[], string[], ReturnType<typeof collapsedBadge>]>([
  [
    "対応待ちはエージェントを、完了はタスクを数える",
    [task("1", "waiting", "waiting"), task("2", "working"), task("3", "idle")],
    ["3"],
    { kind: "attention", waiting: 2, done: 1 },
  ],
  ["完了だけ", [task("1", "idle")], ["1"], { kind: "attention", waiting: 0, done: 1 }],
  [
    "作業中はタスクを数える",
    [task("1", "working", "working"), task("2", "starting")],
    [],
    { kind: "working", count: 2 },
  ],
  ["また動き出したら、完了の記録が残っていても作業中", [task("1", "working")], ["1"], { kind: "working", count: 1 }],
  ["どれも無い", [task("1", "idle")], [], null],
])("たたんだ行の件数: %s", (_, tasks, done, badge) => {
  expect(collapsedBadge(tasks, done)).toEqual(badge);
});

const tree = [
  {
    ...ws(
      [group("a", "認証まわり"), group("b", "空")],
      [inGroup(sampleTask, "a", "Login"), inGroup(sampleTask, "", "renovate")],
    ),
    name: "lab",
    title: "Home-Lab",
    archivedTasks: [inGroup(sampleTask, "", "古い Login")],
  },
  { ...sampleTree[1], title: "仕事", tasks: [inGroup(sampleTask, "", "集計")], archivedTasks: [] },
];
const titles = (all: WorkspaceView[]) =>
  all.map((w) => [w.title, w.groups.map((g) => g.title), w.tasks.map((t) => t.title), w.archivedTasks.length]);

test.each<[string, string, unknown]>([
  ["ワークスペースに当たれば中を全部残す", "home", [["Home-Lab", ["認証まわり", "空"], ["Login", "renovate"], 1]]],
  ["グループに当たればその中を全部残す", "認証", [["Home-Lab", ["認証まわり"], ["Login"], 0]]],
  ["タスクは大文字と小文字を区別せず、アーカイブ済みも当てる", "LOGIN", [["Home-Lab", ["認証まわり"], ["Login"], 1]]],
  ["未分類のタスクだけ", "renov", [["Home-Lab", [], ["renovate"], 0]]],
  ["どれにも当たらない", "zzz", []],
])("絞り込み: %s", (_, query, expected) => {
  expect(titles(filterWorkspaces(tree, query))).toEqual(expected);
});

test("空白だけの絞り込みは元のまま返す", () => {
  expect(filterWorkspaces(tree, "  ")).toBe(tree);
});
