import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentView, Api, RemoteWorkspaceView, TaskView } from "../../api/client";
import { advance } from "../../testing/advance";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  cleanRemains,
  sampleActiveRemote,
  sampleLead,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { Sidebar } from "./Sidebar";

afterEach(() => vi.useRealTimers());

function renderSidebar(props: Partial<React.ComponentProps<typeof Sidebar>> = {}, api?: Api, version?: string) {
  const handlers = {
    onSelect: vi.fn(),
    onSettings: vi.fn(),
    onRename: vi.fn(),
    onClose: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onCloseAgent: vi.fn(),
    onReopenAgent: vi.fn(),
    onDeleteAgents: vi.fn(),
  };
  renderWithApi(
    <Sidebar
      workspace={sampleTree[0]}
      ready
      switcher={<button>切り替える</button>}
      selectedTaskId={null}
      selectedAgentId={null}
      selectedRemote={null}
      onSelectRemote={() => {}}
      doneTaskIds={[]}
      {...handlers}
      {...props}
    />,
    { api, version },
  );
  return handlers;
}

const withTasks = (...tasks: TaskView[]) => ({ ...sampleTree[0], tasks });

// タスクの行と、その下に並ぶ行の読み上げの名前(aria-hidden の印と、メニューのボタンを除いた textContent)
function rowsOf(title: string): string[] {
  const item = screen.getByRole("button", { name: `${title} のメニュー` }).closest("li");
  if (!item) throw new Error(`${title} の li がありません`);
  return within(item)
    .getAllByRole("button")
    .filter((b) => !b.getAttribute("aria-label")?.endsWith(" のメニュー"))
    .map((b) => {
      const copy = b.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return copy.textContent ?? "";
    });
}

test("選んでいるリード付きのタスクだけ、エージェントの行を並べ、リードの行は作らない", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleLead.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "aurora 対応待ち",
    "warden-tf 待機中",
  ]);
  expect(screen.queryByText("リード")).toBeNull();
});

test("表示名のあるエージェントの行は、表示名と worktree の名前を並べる", () => {
  const agents = sampleTeamTask.agents.map((a) => (a.name === "aurora" ? { ...a, title: "ログインの修正" } : a));
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }), selectedTaskId: sampleTeamTask.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "ログインの修正 aurora 対応待ち",
    "warden-tf 待機中",
  ]);
});

test("クローズ済みのエージェントはたたんで並べ、開いて会話を見るか再開できる", async () => {
  const user = userEvent.setup();
  const agents = sampleTeamTask.agents.map((a) =>
    a.name === "warden-tf" ? { ...a, status: "stopped" as const, closed: true } : a,
  );
  const [, , closed] = agents;
  const task = { ...sampleTeamTask, agents };
  const { onSelect, onReopenAgent } = renderSidebar({ workspace: withTasks(task), selectedTaskId: task.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 対応待ち 1",
    "aurora 対応待ち",
    "クローズ済み 1",
  ]);

  await user.click(screen.getByRole("button", { name: "クローズ済み 1" }));
  await user.click(screen.getByRole("button", { name: "warden-tf 停止中" }));
  expect(onSelect).toHaveBeenCalledWith(task, closed);
  await user.click(screen.getByRole("button", { name: "warden-tf のメニュー" }));
  await user.click(await screen.findByRole("button", { name: "エージェントを再開" }));
  await waitFor(() => expect(onReopenAgent).toHaveBeenCalledWith(closed));
});

test("クローズ済みのエージェントを、1 体ずつかまとめて削除でき、変更の残るものには印を出す", async () => {
  const user = userEvent.setup();
  const agents = sampleTeamTask.agents.map((a) =>
    a.role === "agent" ? { ...a, status: "stopped" as const, closed: true } : a,
  );
  const [, aurora, warden] = agents;
  const checkDeleteAgents = vi.fn(async () => [
    { ...cleanRemains(aurora.id), uncommitted: ["main.go"], disposable: false },
    cleanRemains(warden.id),
  ]);
  const task = { ...sampleTeamTask, agents };
  const { onDeleteAgents } = renderSidebar(
    { workspace: withTasks(task), selectedTaskId: task.id },
    fakeApi({ checkDeleteAgents }),
  );
  // たたんでいるあいだは調べない
  expect(checkDeleteAgents).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "クローズ済み 2" }));
  expect(await screen.findByRole("button", { name: "aurora 未コミットの変更あり" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "warden-tf 停止中" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "warden-tf のメニュー" }));
  await user.click(await screen.findByRole("button", { name: "エージェントを削除" }));
  await waitFor(() => expect(onDeleteAgents).toHaveBeenCalledWith([warden]));
  await user.click(screen.getByRole("button", { name: "すべて削除" }));
  expect(onDeleteAgents).toHaveBeenLastCalledWith([aurora, warden]);
});

test("選んでいないリード付きのタスクには、エージェントの行を出さない", () => {
  renderSidebar();
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える 対応待ち 1"]);
});

test("リードの返事待ちも、タスクの行の件数に数える", () => {
  const agents: AgentView[] = [{ ...sampleLead, status: "waiting" }, ...sampleTeamTask.agents.slice(1)];
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }) });
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える 対応待ち 2"]);
});

// 右端に見える文言(読み上げだけのものを除く)
const visibleNote = (title: string) => {
  const row = screen.getByRole("button", { name: new RegExp(`^${title} (?!のメニュー)`) });
  return row.querySelector(":scope > span:last-child > :not(.sr-only)")?.textContent ?? "";
};
const glyphOf = (title: string) =>
  screen
    .getByRole("button", { name: new RegExp(`^${title} (?!のメニュー)`) })
    .querySelector("[data-status]")
    ?.getAttribute("data-status");

test.each<[string, AgentView["status"][], boolean, string, string, string]>([
  ["リードが待っていても、エージェントが動いていれば作業中", ["idle", "working"], false, "working", "作業中", ""],
  ["動きなし", ["idle", "stopped"], false, "idle", "待機中", ""],
  ["完了は、見るまで文言でも出す", ["idle", "stopped"], true, "done", "完了", "完了"],
  ["また動き出したら、記録が残っていても作業中", ["working", "idle"], true, "working", "作業中", ""],
])("タスクの行: %s", (_, statuses, done, glyph, spoken, visible) => {
  const agents = statuses.map((status, i) => ({ ...sampleTeamTask.agents[i], status }));
  renderSidebar({
    workspace: withTasks({ ...sampleTeamTask, agents }),
    doneTaskIds: done ? [sampleTeamTask.id] : [],
  });
  expect(rowsOf("コールバックを揃える")).toEqual([`コールバックを揃える ${spoken}`]);
  expect(glyphOf("コールバックを揃える")).toBe(glyph);
  expect(visibleNote("コールバックを揃える")).toBe(visible);
});

test("ソロのタスクは状態だけを添えた 1 行で、押すと唯一のエージェントを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar();
  expect(rowsOf("fix-warden-login")).toEqual(["fix-warden-login 対応待ち"]);
  expect(rowsOf("add-renovate")).toEqual(["add-renovate 作業中"]);
  await user.click(screen.getByRole("button", { name: "fix-warden-login 対応待ち" }));
  expect(onSelect).toHaveBeenCalledWith(sampleTask, sampleTask.agents[0]);
});

test("リード付きのタスクを押すとリードを、エージェントの行を押すとそのエージェントを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleLead.id });
  await user.click(screen.getByRole("button", { name: /^コールバックを揃える 対応待ち/ }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleLead);
  await user.click(screen.getByRole("button", { name: "aurora 対応待ち" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleTeamAgent);
});

test("見ている会話の行だけに aria-current が付く", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleTeamAgent.id });
  const current = screen.getAllByRole("button").filter((b) => b.getAttribute("aria-current") === "true");
  expect(current).toEqual([screen.getByRole("button", { name: "aurora 対応待ち" })]);
});

test("行の「…」はタスクを選ばずにメニューを開き、項目はそのタスクで呼ばれる", async () => {
  const user = userEvent.setup();
  const { onSelect, onClose } = renderSidebar();
  await user.click(screen.getByRole("button", { name: "コールバックを揃える のメニュー" }));
  const menu = screen.getByRole("dialog", { name: "コールバックを揃える" });
  await user.click(within(menu).getByRole("button", { name: "タスクを削除" }));

  await waitFor(() => expect(onClose).toHaveBeenCalledWith(sampleTeamTask));
  expect(onSelect).not.toHaveBeenCalled();
});

test("タスクが無ければ「まだありません」とだけ出し、作るボタンは置かない", () => {
  renderSidebar({ workspace: withTasks() });
  expect(screen.getByText("まだありません")).toBeTruthy();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["切り替える", "設定"]);
});

test("ワークスペースが無いか、まだ読めていないときは、切り替えも「まだありません」も出さず、設定は押せる", async () => {
  const user = userEvent.setup();
  const { onSettings } = renderSidebar({ workspace: null, ready: false });
  expect(screen.queryByText("まだありません")).toBeNull();
  expect(screen.queryByRole("button", { name: "切り替える" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "設定" }));
  expect(onSettings).toHaveBeenCalled();
});

test("プランの使用率を出す", async () => {
  const window = { name: "5h", percent: 42, resetsAt: "" };
  renderSidebar(
    {},
    fakeApi({
      planUsage: async () => [{ ai: "claude", windows: [window], takenAt: new Date().toISOString() }],
    }),
  );
  expect(await screen.findByRole("list", { name: "Claude のプランの使用率" })).toBeTruthy();
});

test("アーカイブ済みのタスクは件数だけ出してたたみ、開くと戻すか削除できる", async () => {
  const user = userEvent.setup();
  const { onRestore, onClose } = renderSidebar({
    workspace: { ...sampleTree[0], tasks: [], archivedTasks: [sampleTask] },
  });
  expect(screen.queryByText("fix-warden-login")).toBeNull();

  await user.click(screen.getByRole("button", { name: "アーカイブ済み 1" }));
  expect(screen.getByText("fix-warden-login")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "fix-warden-login を戻す" }));
  expect(onRestore).toHaveBeenCalledWith(sampleTask);
  await user.click(screen.getByRole("button", { name: "fix-warden-login を削除" }));
  expect(onClose).toHaveBeenCalledWith(sampleTask);
});

test("アーカイブ済みのタスクが無ければ、その段を出さない", () => {
  renderSidebar();
  expect(screen.queryByRole("button", { name: /アーカイブ済み/ })).toBeNull();
});

test("設定の隣に、アプリの版を出す", () => {
  renderSidebar({}, undefined, "v2026.12.27.002");
  expect(screen.getByText("v2026.12.27.002")).toBeTruthy();
});

const remoteApi = () => {
  const remoteStatus = vi.fn(async () => sampleActiveRemote);
  const remoteTasks = vi.fn(async (): Promise<RemoteWorkspaceView[]> => [
    {
      title: "仕事用",
      // 手元のタスクと同じ ID の、相手のタスク
      tasks: [{ id: sampleTask.id, title: "在庫の集計", agents: [] }],
    },
  ]);
  return { api: fakeApi({ remoteStatus, remoteTasks }), remoteStatus, remoteTasks };
};

test("リモート接続の設定がオフなら、相手のタスクを出さず、問い合わせもしない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { api, remoteStatus, remoteTasks } = remoteApi();
  renderSidebar({}, api);
  await advance(20);
  expect(remoteStatus).not.toHaveBeenCalled();
  expect(remoteTasks).not.toHaveBeenCalled();
  expect(screen.queryByText("在庫の集計")).toBeNull();
});

test("同じ ID の相手のタスクがあっても、選んでいる行は手元のものだけ", async () => {
  const { api } = remoteApi();
  renderSidebar({ onRemote: () => {}, selectedTaskId: sampleTask.id }, api);
  expect(await screen.findByText("在庫の集計")).toBeTruthy();
  const current = document.querySelectorAll('[aria-current="true"]');
  expect([...current].map((n) => n.textContent)).toEqual(["fix-warden-login 対応待ち"]);
});

// 相手を connected の数だけ並べた状態を返す Api。切れている相手も 1 台覚えている
function badgeApi(connected: number) {
  const peer = sampleActiveRemote.peers[0]!;
  const peers = [
    ...Array.from({ length: connected }, (_, i) => ({ ...peer, id: `peer-${i}`, canListTasks: false })),
    { ...peer, id: "lost", connected: false, canListTasks: false },
  ];
  const remoteStatus = vi.fn(async () => ({ ...sampleActiveRemote, peers }));
  return { api: fakeApi({ remoteStatus }), remoteStatus };
}

test.each<[number, string]>([
  [1, "リモート接続 接続中"],
  [2, "リモート接続 2 台接続中"],
])("つながっている相手が %i 台なら、「リモート接続」のボタンに印を付ける", async (count, name) => {
  renderSidebar({ onRemote: () => {} }, badgeApi(count).api);
  expect(await screen.findByRole("button", { name })).toBeTruthy();
});

test("つながっている相手がいなければ、印を出さない", async () => {
  const { api, remoteStatus } = badgeApi(0);
  renderSidebar({ onRemote: () => {} }, api);
  await waitFor(() => expect(remoteStatus).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.getByRole("button", { name: "リモート接続" }).textContent?.trim()).toBe("リモート接続");
});

test("リモート接続の行が無ければ、状態を問い合わせない", async () => {
  const { api, remoteStatus } = badgeApi(1);
  renderSidebar({}, api);
  await act(async () => {});
  expect(remoteStatus).not.toHaveBeenCalled();
});
