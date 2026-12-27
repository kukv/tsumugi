import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Api, TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleLead, sampleTask, sampleTeamAgent, sampleTeamTask, sampleTree } from "../../testing/samples";
import { Sidebar } from "./Sidebar";

function renderSidebar(props: Partial<React.ComponentProps<typeof Sidebar>> = {}, api?: Api) {
  const handlers = {
    onSelect: vi.fn(),
    onSettings: vi.fn(),
    onRename: vi.fn(),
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

test("選んでいるリード付きのタスクだけ、エージェントの行を並べ、リードの行は作らない", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleLead.id });
  expect(rowsOf("コールバックを揃える")).toEqual([
    "コールバックを揃える リード 作業中 対応待ち 1",
    "aurora 対応待ち",
    "warden-tf 待機中",
  ]);
  expect(screen.queryByText("リード")).toBeNull();
});

test("選んでいないリード付きのタスクには、エージェントの行を出さない", () => {
  renderSidebar();
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える リード 作業中 対応待ち 1"]);
});

test("リードの返事待ちも、タスクの行の件数に数える", () => {
  const agents = [{ ...sampleLead, status: "waiting" }, ...sampleTeamTask.agents.slice(1)];
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }) });
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える リード 対応待ち 対応待ち 2"]);
});

test("返事待ちが無ければ、リードの状態を出す", () => {
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents: [{ ...sampleLead, status: "idle" }] }) });
  expect(rowsOf("コールバックを揃える")).toEqual(["コールバックを揃える リード 待機中"]);
});

test.each([
  ["working", "text-working"],
  ["waiting", "text-waiting"],
  ["idle", "text-idle"],
])("リードの印の色は、エージェントでなくリードの状態に従う(%s)", (status, color) => {
  const agents = [{ ...sampleLead, status }, ...sampleTeamTask.agents.slice(1)];
  renderSidebar({ workspace: withTasks({ ...sampleTeamTask, agents }) });
  const glyph = screen.getByRole("button", { name: /^コールバックを揃える リード/ }).querySelector("svg");
  expect(glyph?.classList.contains(color)).toBe(true);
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
  await user.click(screen.getByRole("button", { name: /^コールバックを揃える リード/ }));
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
  await user.click(within(menu).getByRole("button", { name: "タスクを終了" }));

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
