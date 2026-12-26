import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Api, TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask, sampleTree } from "../../testing/samples";
import { Sidebar } from "./Sidebar";

function renderSidebar(props: Partial<React.ComponentProps<typeof Sidebar>> = {}, api?: Api) {
  const handlers = {
    onSelect: vi.fn(),
    onSettings: vi.fn(),
    onRename: vi.fn(),
    onAddAgent: vi.fn(),
    onClose: vi.fn(),
  };
  renderWithApi(
    <Sidebar
      workspace={sampleTree[0]}
      ready
      switcher={<button>切り替える</button>}
      selectedTaskId={null}
      selectedAgentId={null}
      {...handlers}
      {...props}
    />,
    { api },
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

test("選んでいるオーケストレーター付きのタスクだけ、エージェントの行を並べ、オーケストレーターの行は作らない", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleOrchestrator.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える 指揮 作業中 返事待ち 1",
    "aurora 返事待ち",
    "warden-tf 待機中",
  ]);
  expect(screen.queryByText("オーケストレーター")).toBeNull();
});

test("選んでいないオーケストレーター付きのタスクには、エージェントの行を出さない", () => {
  renderSidebar();
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える 指揮 作業中 返事待ち 1"]);
});

test("オーケストレーターの返事待ちも、タスクの行の件数に数える", () => {
  const agents = [{ ...sampleOrchestrator, status: "waiting" }, ...sampleTeamTask.agents.slice(1)];
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }) });
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える 指揮 返事待ち 返事待ち 2"]);
});

test("返事待ちが無ければ、オーケストレーターの状態を出す", () => {
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents: [{ ...sampleOrchestrator, status: "idle" }] }) });
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える 指揮 待機中"]);
});

test.each([
  ["working", "text-working"],
  ["waiting", "text-waiting"],
  ["idle", "text-idle"],
])("指揮の印の色は、エージェントでなく指揮の状態に従う(%s)", (status, color) => {
  const agents = [{ ...sampleOrchestrator, status }, ...sampleTeamTask.agents.slice(1)];
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }) });
  const glyph = screen.getByRole("button", { name: /^コールバックを揃える 指揮/ }).querySelector("svg");
  expect(glyph?.classList.contains(color)).toBe(true);
});

test("ソロのタスクは状態だけを添えた 1 行で、押すと唯一のエージェントを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar();
  expect(rowsOf("fix-warden-login")).toEqual(["fix-warden-login 返事待ち"]);
  expect(rowsOf("add-renovate")).toEqual(["add-renovate 作業中"]);
  await user.click(screen.getByRole("button", { name: "fix-warden-login 返事待ち" }));
  expect(onSelect).toHaveBeenCalledWith(sampleTask, sampleTask.agents[0]);
});

test("オーケストレーター付きのタスクを押すとオーケストレーターを、エージェントの行を押すとそのエージェントを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleOrchestrator.id });
  await user.click(screen.getByRole("button", { name: /^コールバックを揃える 指揮/ }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleOrchestrator);
  await user.click(screen.getByRole("button", { name: "aurora 返事待ち" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleTeamAgent);
});

test("見ている会話の行だけに aria-current が付く", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleTeamAgent.id });
  const current = screen.getAllByRole("button").filter((b) => b.getAttribute("aria-current") === "true");
  expect(current).toEqual([screen.getByRole("button", { name: "aurora 返事待ち" })]);
});

test("行の「…」はタスクを選ばずにメニューを開き、項目はそのタスクで呼ばれる", async () => {
  const user = userEvent.setup();
  const { onSelect, onClose } = renderSidebar();
  await user.click(screen.getByRole("button", { name: "コールバックを揃える のメニュー" }));
  const menu = screen.getByRole("dialog", { name: "コールバックを揃える" });
  await user.click(within(menu).getByRole("button", { name: "タスクを閉じる" }));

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
  const window = { known: true, percent: 42, resetsAt: "" };
  renderSidebar(
    {},
    fakeApi({
      planUsage: async () => ({ known: true, fiveHour: window, weekly: window, takenAt: new Date().toISOString() }),
    }),
  );
  expect(await screen.findByRole("list", { name: "プランの使用率" })).toBeTruthy();
});
