import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, createRef, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentView, Api, RemoteWorkspaceView, TaskView, WorkspaceView } from "../../api/client";
import type { Platform } from "../../app/platform";
import { advance } from "../../testing/advance";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  cleanRemains,
  sampleActiveRemote,
  sampleLead,
  sampleManyWorkspaces,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { stubScroll } from "../../testing/stubScroll";
import { TaskList } from "./TaskList";

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

type Props = ComponentProps<typeof TaskList>;

function renderList(
  props: Partial<Props> = {},
  { api, version, platform }: { api?: Api; version?: string; platform?: Platform } = {},
) {
  const handlers = {
    onPickWorkspace: vi.fn(),
    onNewTask: vi.fn(),
    onNewWorkspace: vi.fn(),
    onSelect: vi.fn(),
    onSelectRemote: vi.fn(),
    onRestore: vi.fn(),
    onOpenDialog: vi.fn(),
    onOpenSettings: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onClose: vi.fn(),
    onMove: vi.fn(),
    onNewGroup: vi.fn(),
    onCloseAgent: vi.fn(),
    onReopenAgent: vi.fn(),
    onDeleteAgents: vi.fn(),
  };
  const all = props.workspaces ?? sampleTree;
  const filterRef = createRef<HTMLInputElement>();
  const element = (next: Partial<Props>) => (
    <TaskList
      workspaces={all}
      ready
      currentWorkspace="home-lab"
      selectedTaskId={null}
      selectedAgentId={null}
      selectedRemote={null}
      doneTaskIds={[]}
      remote={false}
      filterRef={filterRef}
      revealSeq={0}
      visible
      headerStart={0}
      groupsOf={(name) => all.find((w) => w.name === name)?.groups ?? []}
      {...handlers}
      {...next}
    />
  );
  // 開く合図は、あとから props を替えて送る
  let update: (next: Partial<Props>) => void = () => {};
  function Harness() {
    const [current, setCurrent] = useState(props);
    update = setCurrent;
    return element(current);
  }
  const result = renderWithApi(<Harness />, { api, version, platform });
  const setProps = (next: Partial<Props>) => act(() => update(next));
  return { user: userEvent.setup(), filterRef, setProps, ...handlers, ...result };
}

const ws = (name: string) => within(screen.getByRole("group", { name }));
const filter = () => screen.getByRole("textbox", { name: "絞り込み" });
const withTasks = (...tasks: TaskView[]): WorkspaceView[] => [{ ...sampleTree[0], groups: [], tasks }];
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();

// 読み上げの名前(aria-hidden の印を除き、続く空白は 1 つに数える)
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return copy.textContent?.replace(/\s+/g, " ").trim() ?? "";
}
// タスクの行と、その下に並ぶ行の読み上げの名前(メニューのボタンは除く)
function rowsOf(title: string): string[] {
  const item = button(`${title} のメニュー`).closest("li");
  if (!item) throw new Error(`${title} の li がありません`);
  return within(item)
    .getAllByRole("button")
    .filter((b) => !b.getAttribute("aria-label")?.endsWith(" のメニュー"))
    .map(spoken);
}
const currentRows = () => [...document.querySelectorAll('[aria-current="true"]')].map(spoken);

test("2 つのワークスペースのタスクが、切り替えずに両方見え、グループの下と未分類に並ぶ", () => {
  renderList();
  expect(ws("home-lab").getByRole("button", { name: /^コールバックを揃える 対応待ち/ })).toBeTruthy();
  expect(ws("task-mgmt").getByRole("button", { name: /^feat\/login 停止中|^feat\/login 待機中/ })).toBeTruthy();
  expect(ws("認証まわり").getByRole("button", { name: /^コールバックを揃える 対応待ち/ })).toBeTruthy();
  expect(ws("未分類").getByRole("button", { name: /^add-renovate 作業中/ })).toBeTruthy();
  // グループが 1 つも無ければ、未分類の見出しは出さない
  expect(ws("task-mgmt").queryByRole("button", { name: "未分類" })).toBeNull();
});

test("選んでいないタスクは、動いているリードとエージェントの行だけを並べる", () => {
  renderList();
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "リード 作業中",
    "aurora 対応待ち",
  ]);
});

test("選んでいるタスクは、待機中のエージェントも並べる。リードが動いていなければ、リードの行は出さない", () => {
  const agents = [{ ...sampleLead, status: "idle" as const }, ...sampleTeamTask.agents.slice(1)];
  renderList({ workspaces: withTasks({ ...sampleTeamTask, agents }), selectedTaskId: sampleTeamTask.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "aurora 対応待ち",
    "warden-tf 待機中",
  ]);
});

test("表示名のあるエージェントの行は、表示名と worktree の名前を並べ、触れると両方を出す", () => {
  const agents = sampleTeamTask.agents.map((a) => (a.name === "aurora" ? { ...a, title: "ログインの修正" } : a));
  renderList({ workspaces: withTasks({ ...sampleTeamTask, agents }) });
  expect(button("ログインの修正 aurora 対応待ち").getAttribute("title")).toBe("ログインの修正（aurora）");
});

test("タスクの行に触れると、作ったときのタスク名が出る", () => {
  renderList();
  expect(button(/^コールバックを揃える 対応待ち/).getAttribute("title")).toBe("unify-callback");
});

test("作業中と対応待ちの行に、今やっていることを出し、触れると全文が出る", async () => {
  const currentWorks = vi.fn(async () => [
    { agentId: sampleLead.id, text: "許可待ち: Bash terraform plan", detail: "terraform plan" },
    { agentId: sampleTeamAgent.id, text: "Bash: bun test auth", detail: "bun test auth" },
  ]);
  const { user, onSelect } = renderList({}, { api: fakeApi({ currentWorks }) });
  const detail = await screen.findByText("Bash: bun test auth");
  expect(detail.getAttribute("title")).toBe("bun test auth");
  await user.click(button(/^リード 作業中 許可待ち: Bash terraform plan$/));
  expect(onSelect).toHaveBeenCalledWith(sampleTeamTask, sampleLead);
  expect(currentWorks).toHaveBeenCalledTimes(1);
});

test("リードのいないタスクは行を増やさず、タスクの行に今やっていることを出す", async () => {
  const currentWorks = async () => [{ agentId: sampleTask.agents[0].id, text: "回答待ち", detail: "" }];
  renderList({}, { api: fakeApi({ currentWorks }) });
  await screen.findByText("回答待ち");
  expect(rowsOf("fix-warden-login")).toEqual(["fix-warden-login 対応待ち 回答待ち"]);
});

test("今やっていることが読めなければ、2 段目を出さない", async () => {
  renderList({}, { api: fakeApi({ currentWorks: () => Promise.reject(new Error("no")) }) });
  await act(async () => {});
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "リード 作業中",
    "aurora 対応待ち",
  ]);
});

test("タスクを押すとリードかソロのエージェントを、エージェントの行を押すとそのエージェントを選ぶ", async () => {
  const { user, onSelect } = renderList();
  await user.click(button(/^コールバックを揃える 対応待ち/));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleLead);
  await user.click(button("aurora 対応待ち"));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleTeamAgent);
  await user.click(button("fix-warden-login 対応待ち"));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTask, sampleTask.agents[0]);
});

test("aria-current は見ている会話の行の 1 つだけ。リードとの会話ではタスクの行に付ける", () => {
  const first = renderList({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleTeamAgent.id });
  expect(currentRows()).toEqual(["aurora 対応待ち"]);
  first.unmount();
  renderList({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleLead.id });
  expect(currentRows()).toEqual(["コールバックを揃える 対応待ち 1"]);
});

test("今のワークスペースの名前に aria-current=location を付け、触れるとディレクトリが出る", () => {
  renderList();
  expect(button("home-lab").getAttribute("aria-current")).toBe("location");
  expect(button("home-lab").getAttribute("title")).toBe("/Users/me/dev/workspaces/home-lab");
  expect(button("task-mgmt").getAttribute("aria-current")).toBeNull();
});

test("ワークスペースの名前を押すと移り、矢印を押すとたたむだけ。たたみ方は残る", async () => {
  const { user, onPickWorkspace, unmount } = renderList();
  await user.click(button("task-mgmt"));
  expect(onPickWorkspace).toHaveBeenCalledWith("task-mgmt");

  await user.click(button("home-lab の開閉"));
  expect(onPickWorkspace).toHaveBeenCalledTimes(1);
  expect(button("home-lab の開閉").getAttribute("aria-expanded")).toBe("false");
  noButton(/^add-renovate/);
  unmount();
  renderList();
  noButton(/^add-renovate/);
});

test("⌘ の番号は先頭の 5 個にだけ付く", () => {
  renderList({ workspaces: sampleManyWorkspaces });
  const keys = [...document.querySelectorAll("kbd")].map((k) => k.textContent);
  expect(keys).toEqual(["⌘1", "⌘2", "⌘3", "⌘4", "⌘5"]);
});

test("Windows では番号を Ctrl+ で出す", () => {
  renderList({}, { platform: "windows" });
  expect([...document.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["Ctrl+1", "Ctrl+2"]);
});

test("たたんだワークスペースとグループに、対応待ちと完了の件数を出す。開いていれば出さない", async () => {
  const done = {
    ...sampleTeamTask,
    id: "done",
    title: "済んだ",
    agents: [{ ...sampleTeamAgent, status: "idle" as const }],
  };
  const all = [{ ...sampleTree[0], tasks: [...sampleTree[0].tasks, done] }, sampleTree[1]];
  const { user } = renderList({ workspaces: all, doneTaskIds: ["done"] });
  const header = () => button("home-lab の開閉").parentElement!;
  expect(header().textContent).not.toContain("対応待ち");
  await user.click(button("home-lab の開閉"));
  expect(spoken(header())).toContain("対応待ち 2 完了 1");
  await user.click(button("home-lab の開閉"));
  await user.click(button("認証まわり"));
  expect(spoken(button("認証まわり").parentElement!)).toContain("対応待ち 1 完了 1");
});

test("対応待ちも完了も無ければ、たたんだ行に作業中の件数を出す", async () => {
  const all = withTasks(sampleTree[0].tasks[2]);
  const { user } = renderList({ workspaces: all });
  await user.click(button("home-lab の開閉"));
  expect(spoken(button("home-lab の開閉").parentElement!)).toContain("作業中 1");
});

test("絞り込むと当たった行とその親だけが出て、たたんであっても見え、Esc で消すと元に戻る", async () => {
  const { user } = renderList();
  await user.click(button("home-lab の開閉"));
  await user.type(filter(), "RENOV");
  expect(button(/^add-renovate 作業中/)).toBeTruthy();
  noButton(/^fix-warden-login/);
  noButton("task-mgmt");
  noButton("新しいワークスペース");
  await user.keyboard("{Escape}");
  expect(filter()).toHaveProperty("value", "");
  noButton(/^add-renovate/);
  expect(button("task-mgmt")).toBeTruthy();
});

test("絞り込んでも、色と ⌘ の番号は元の並びのまま", async () => {
  const { user } = renderList({ workspaces: sampleManyWorkspaces });
  const colorOf = () => button("blog").querySelector('[aria-hidden="true"]')?.className;
  const before = colorOf();
  await user.type(filter(), "blog");
  expect([...document.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["⌘4"]);
  expect(colorOf()).toBe(before);
});

test("どこにも当たらなければ「見つかりません」を出す", async () => {
  const { user } = renderList();
  await user.type(filter(), "zzz");
  expect(screen.getByText("見つかりません")).toBeTruthy();
});

test("変換中の Esc では絞り込みを消さない", async () => {
  const { user } = renderList();
  await user.type(filter(), "re");
  fireEvent.keyDown(filter(), { key: "Escape", keyCode: 229 });
  expect(filter()).toHaveProperty("value", "re");
});

test("絞り込みはアーカイブ済みも名前で当て、たたんだまま件数を出す", async () => {
  const all = [{ ...sampleTree[0], archivedTasks: [{ ...sampleTask, id: "old", title: "add-metrics" }] }];
  const { user } = renderList({ workspaces: all });
  await user.type(filter(), "metrics");
  expect(button("アーカイブ済み 1").getAttribute("aria-expanded")).toBe("false");
  noButton("add-metrics を戻す");
});

test("クローズ済みのエージェントは選んでいるタスクの下にたたみ、開いて会話を見るか再開できる", async () => {
  const agents = sampleTeamTask.agents.map((a) =>
    a.name === "warden-tf" ? { ...a, status: "stopped" as const, closed: true } : a,
  );
  const [, , closed] = agents;
  const task = { ...sampleTeamTask, agents };
  const { user, onSelect, onReopenAgent } = renderList({ workspaces: withTasks(task), selectedTaskId: task.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "リード 作業中",
    "aurora 対応待ち",
    "クローズ済み 1",
  ]);
  await user.click(button("クローズ済み 1"));
  await user.click(button("warden-tf 停止中"));
  expect(onSelect).toHaveBeenCalledWith(task, closed);
  await user.click(button("warden-tf のメニュー"));
  await user.click(await screen.findByRole("button", { name: "エージェントを再開" }));
  await waitFor(() => expect(onReopenAgent).toHaveBeenCalledWith(closed));
});

test("クローズ済みのエージェントを、1 体ずつかまとめて削除でき、変更の残るものには印を出す", async () => {
  const agents = sampleTeamTask.agents.map((a) =>
    a.role === "agent" ? { ...a, status: "stopped" as const, closed: true } : a,
  );
  const [, aurora, warden] = agents;
  const checkDeleteAgents = vi.fn(async () => [
    { ...cleanRemains(aurora.id), uncommitted: ["main.go"], disposable: false },
    cleanRemains(warden.id),
  ]);
  const task = { ...sampleTeamTask, agents };
  const { user, onDeleteAgents } = renderList(
    { workspaces: withTasks(task), selectedTaskId: task.id },
    { api: fakeApi({ checkDeleteAgents }) },
  );
  // たたんでいるあいだは調べない
  expect(checkDeleteAgents).not.toHaveBeenCalled();
  await user.click(button("クローズ済み 2"));
  expect(await screen.findByRole("button", { name: "aurora 未コミットの変更あり" })).toBeTruthy();
  expect(button("warden-tf 停止中")).toBeTruthy();
  await user.click(button("warden-tf のメニュー"));
  await user.click(await screen.findByRole("button", { name: "エージェントを削除" }));
  await waitFor(() => expect(onDeleteAgents).toHaveBeenCalledWith([warden]));
  await user.click(button("すべて削除"));
  expect(onDeleteAgents).toHaveBeenLastCalledWith([aurora, warden]);
});

test("未コミットの変更の無い残り方は「要確認」と出す", async () => {
  const agents = sampleTeamTask.agents.map((a) =>
    a.name === "warden-tf" ? { ...a, status: "stopped" as const, closed: true } : a,
  );
  const checkDeleteAgents = async () => [{ ...cleanRemains(agents[2].id), unpushed: 1, disposable: false }];
  const { user } = renderList(
    { workspaces: withTasks({ ...sampleTeamTask, agents }), selectedTaskId: sampleTeamTask.id },
    { api: fakeApi({ checkDeleteAgents }) },
  );
  await user.click(button("クローズ済み 1"));
  expect(await screen.findByRole("button", { name: "warden-tf 要確認" })).toBeTruthy();
});

const visibleNote = (title: string) =>
  button(new RegExp(`^${title} (?!のメニュー)`)).querySelector("[data-note] > :not(.sr-only)")?.textContent ?? "";
const glyphOf = (title: string) =>
  button(new RegExp(`^${title} (?!のメニュー)`))
    .querySelector("[data-status]")
    ?.getAttribute("data-status");

test.each<[string, AgentView["status"][], boolean, string, string, string]>([
  ["リードが待っていても、エージェントが動いていれば作業中", ["idle", "working"], false, "working", "作業中", ""],
  ["動きなし", ["idle", "stopped"], false, "idle", "待機中", ""],
  ["完了は、見るまで文言でも出す", ["idle", "stopped"], true, "done", "完了", "完了"],
  ["また動き出したら、記録が残っていても作業中", ["working", "idle"], true, "working", "作業中", ""],
  ["リードの返事待ちも件数に数える", ["waiting", "waiting"], false, "waiting", "対応待ち 2", "対応待ち 2"],
])("タスクの行: %s", (_, statuses, done, glyph, note, visible) => {
  const agents = statuses.map((status, i) => ({ ...sampleTeamTask.agents[i], status }));
  renderList({
    workspaces: withTasks({ ...sampleTeamTask, agents }),
    doneTaskIds: done ? [sampleTeamTask.id] : [],
  });
  expect(rowsOf("コールバックを揃える")[0]).toBe(`コールバックを揃える ${note}`);
  expect(glyphOf("コールバックを揃える")).toBe(glyph);
  expect(visibleNote("コールバックを揃える")).toBe(visible);
});

test("行の「…」はタスクを選ばずにメニューを開き、項目はそのタスクで呼ばれる", async () => {
  const { user, onSelect, onClose } = renderList();
  await user.click(button("コールバックを揃える のメニュー"));
  const menu = screen.getByRole("dialog", { name: "コールバックを揃える" });
  await user.click(within(menu).getByRole("button", { name: "タスクを削除" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(sampleTeamTask));
  expect(onSelect).not.toHaveBeenCalled();
});

test("タスクが無いワークスペースには「まだありません」を出す", () => {
  renderList({ workspaces: [{ ...sampleTree[0], groups: [], tasks: [] }, sampleTree[1]] });
  expect(ws("home-lab").getByText("まだありません")).toBeTruthy();
  expect(ws("task-mgmt").queryByText("まだありません")).toBeNull();
});

test("一覧を読み込むまでは「まだありません」を出さず、「新しいワークスペース」を押せない", () => {
  renderList({ workspaces: [], ready: false, currentWorkspace: null });
  expect(screen.queryByText("まだありません")).toBeNull();
  expect(button("新しいワークスペース")).toHaveProperty("disabled", true);
});

test("「新しいワークスペース」と、ワークスペースの行の「＋」", async () => {
  const { user, onNewWorkspace, onNewTask } = renderList();
  await user.click(button("新しいワークスペース"));
  expect(onNewWorkspace).toHaveBeenCalled();
  await user.click(button("task-mgmt に新しいタスク"));
  expect(onNewTask).toHaveBeenCalledWith("task-mgmt", "");
});

test("ワークスペースの行の「…」から、タスクとグループの作成、名前の変更、方針の編集、設定、削除ができる", async () => {
  const { user, onNewTask, onOpenDialog, onOpenSettings } = renderList();
  const choose = async (name: string) => {
    await user.click(button("home-lab のメニュー"));
    await user.click(within(screen.getByRole("dialog", { name: "home-lab" })).getByRole("button", { name }));
  };
  await user.click(button("home-lab のメニュー"));
  expect(
    within(screen.getByRole("dialog", { name: "home-lab" }))
      .getAllByRole("button")
      .map(spoken),
  ).toEqual(["新しいタスク", "新しいグループ", "名前を変更", "方針を編集", "ワークスペースの設定", "home-lab を削除"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await choose("新しいタスク");
  await waitFor(() => expect(onNewTask).toHaveBeenCalledWith("home-lab", ""));
  for (const name of ["新しいグループ", "名前を変更", "方針を編集", "home-lab を削除"]) await choose(name);
  await choose("ワークスペースの設定");
  await waitFor(() => expect(onOpenSettings).toHaveBeenCalledWith("home-lab"));
  expect(onOpenDialog.mock.calls.flat()).toEqual([
    { kind: "newGroup", workspace: "home-lab" },
    { kind: "renameWorkspace", name: "home-lab" },
    { kind: "editPolicy", name: "home-lab" },
    { kind: "closeWorkspace", name: "home-lab" },
  ]);
});

test("行とメニューは表示名を使い、操作には作ったときの名前を渡す", async () => {
  const renamed = { ...sampleTree[1], title: "仕事" };
  const { user, onPickWorkspace, onOpenDialog } = renderList({ workspaces: [sampleTree[0], renamed] });
  await user.click(button("仕事"));
  expect(onPickWorkspace).toHaveBeenCalledWith("task-mgmt");
  await user.click(button("仕事 のメニュー"));
  await user.click(button("仕事 を削除"));
  await waitFor(() => expect(onOpenDialog).toHaveBeenCalledWith({ kind: "closeWorkspace", name: "task-mgmt" }));
});

test("グループの行の「…」から、タスクの作成、名前の変更、解除ができる", async () => {
  const removeGroup = vi.fn(async () => {});
  const { user, onNewTask, onOpenDialog } = renderList({}, { api: fakeApi({ removeGroup }) });
  const choose = async (name: string) => {
    await user.click(button("認証まわり のメニュー"));
    await user.click(within(screen.getByRole("dialog", { name: "認証まわり" })).getByRole("button", { name }));
  };
  await choose("新しいタスク");
  await waitFor(() => expect(onNewTask).toHaveBeenCalledWith("home-lab", "auth-group"));
  await choose("名前を変更");
  await waitFor(() =>
    expect(onOpenDialog).toHaveBeenCalledWith({ kind: "renameGroup", workspace: "home-lab", groupId: "auth-group" }),
  );
  await choose("グループを解除");
  await waitFor(() => expect(removeGroup).toHaveBeenCalledWith("home-lab", "auth-group"));
});

test("アーカイブ済みのタスクはワークスペースの最後に件数だけ出してたたみ、開くと戻すか削除できる", async () => {
  const { user, onRestore, onClose } = renderList({
    workspaces: [{ ...sampleTree[0], groups: [], tasks: [], archivedTasks: [sampleTask] }],
  });
  expect(screen.queryByText("fix-warden-login")).toBeNull();
  await user.click(button("アーカイブ済み 1"));
  expect(screen.getByText("fix-warden-login")).toBeTruthy();
  await user.click(button("fix-warden-login を戻す"));
  expect(onRestore).toHaveBeenCalledWith(sampleTask);
  await user.click(button("fix-warden-login を削除"));
  expect(onClose).toHaveBeenCalledWith(sampleTask);
});

test("アーカイブ済みのタスクが無ければ、その段を出さない", () => {
  renderList();
  noButton(/アーカイブ済み/);
});

test("一覧の下に、プランの使用率と版を出す", async () => {
  const window = { name: "5h", percent: 42, resetsAt: "" };
  const planUsage = async () => [{ ai: "claude" as const, windows: [window], takenAt: new Date().toISOString() }];
  renderList({}, { api: fakeApi({ planUsage }), version: "v2026.12.27.002" });
  expect(await screen.findByRole("list", { name: "Claude のプランの使用率" })).toBeTruthy();
  expect(screen.getByText("v2026.12.27.002")).toBeTruthy();
});

test("対応待ちを出している間は、絞り込みの代わりに見出しを出し、下の使用率と版は残す", () => {
  renderList({ waiting: <p>待ちの一覧</p> }, { version: "v1" });
  expect(screen.getByRole("heading", { name: "対応待ち" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "絞り込み" })).toBeNull();
  expect(screen.getByText("待ちの一覧")).toBeTruthy();
  expect(screen.getByText("v1")).toBeTruthy();
  noButton(/^add-renovate/);
});

test("開く合図で、たたんだ親を開いて行が見える所まで送り、隠す絞り込みは消す", async () => {
  const { scrollIntoView } = stubScroll();
  localStorage.setItem("tsumugi.collapsed", '["ws:home-lab","group:auth-group"]');
  const props = { selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleTeamAgent.id };
  const first = renderList(props);
  // 起動しただけでは、たたみ方を変えない
  noButton("aurora 対応待ち");
  await first.user.type(filter(), "feat");
  first.setProps({ ...props, revealSeq: 1 });
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  expect(filter()).toHaveProperty("value", "");
  expect(scrollIntoView.mock.contexts[0]).toBe(button("aurora 対応待ち"));
});

const remoteApi = () => {
  const remoteStatus = vi.fn(async () => sampleActiveRemote);
  const remoteTasks = vi.fn(async (): Promise<RemoteWorkspaceView[]> => [
    // 手元のタスクと同じ ID の、相手のタスク
    { title: "仕事用", tasks: [{ id: sampleTask.id, title: "在庫の集計", agents: [] }] },
  ]);
  return { api: fakeApi({ remoteStatus, remoteTasks }), remoteStatus, remoteTasks };
};

test("リモート接続の設定がオフなら、相手のタスクを出さず、問い合わせもしない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { api, remoteStatus, remoteTasks } = remoteApi();
  renderList({}, { api });
  await advance(20);
  expect(remoteStatus).not.toHaveBeenCalled();
  expect(remoteTasks).not.toHaveBeenCalled();
  expect(screen.queryByText("在庫の集計")).toBeNull();
});

test("同じ ID の相手のタスクがあっても、選んでいる行は手元のものだけ", async () => {
  const { api } = remoteApi();
  renderList({ remote: true, selectedTaskId: sampleTask.id }, { api });
  expect(await screen.findByText("在庫の集計")).toBeTruthy();
  expect(currentRows()).toEqual(["fix-warden-login 対応待ち"]);
});

test("相手の PC のタスクも名前で絞り込み、当たるタスクの無い PC は出さず、当たれば「見つかりません」を出さない", async () => {
  const { api } = remoteApi();
  const { user } = renderList({ remote: true }, { api });
  await screen.findByText("在庫の集計");
  await user.type(filter(), "在庫");
  expect(screen.getByText("在庫の集計")).toBeTruthy();
  expect(screen.queryByText("見つかりません")).toBeNull();
  await user.clear(filter());
  await user.type(filter(), "renov");
  expect(screen.queryByText("在庫の集計")).toBeNull();
  expect(screen.queryByText(/^相手の PC:/)).toBeNull();
});

test("グループがあってもタスクが無ければ「まだありません」を出す", () => {
  renderList({ workspaces: [{ ...sampleTree[0], groups: [{ id: "g", title: "通知" }], tasks: [] }] });
  expect(screen.getByText("まだありません")).toBeTruthy();
});

test("絞り込みで外れても、開いた「アーカイブ済み」と「クローズ済み」は開いたまま", async () => {
  const task = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) =>
      a.name === "warden-tf" ? { ...a, status: "stopped" as const, closed: true } : a,
    ),
  };
  const all = [{ ...sampleTree[0], groups: [], tasks: [task], archivedTasks: [{ ...sampleTask, id: "old" }] }];
  const { user } = renderList({ workspaces: all, selectedTaskId: task.id });
  await user.click(button("アーカイブ済み 1"));
  await user.click(button("クローズ済み 1"));
  await user.type(filter(), "zzz");
  await user.keyboard("{Escape}");
  expect(button("アーカイブ済み 1").getAttribute("aria-expanded")).toBe("true");
  expect(button("クローズ済み 1").getAttribute("aria-expanded")).toBe("true");
});

test("今やっていることは、待機中の行には出さない", async () => {
  const currentWorks = vi.fn(async () => [{ agentId: sampleTask.agents[0].id, text: "古い作業", detail: "" }]);
  const idle = { ...sampleTask, agents: [{ ...sampleTask.agents[0], status: "idle" as const }] };
  renderList({ workspaces: withTasks(idle) }, { api: fakeApi({ currentWorks }) });
  await waitFor(() => expect(currentWorks).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByText("古い作業")).toBeNull();
});

test.each<[Platform, string]>([
  ["mac", "絞り込み（⌘O）"],
  ["windows", "絞り込み（Ctrl+O）"],
])("%s では絞り込みの欄に「%s」と案内を出す", (platform, placeholder) => {
  renderList({}, { platform });
  expect(filter().getAttribute("placeholder")).toBe(placeholder);
});
