import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { WorkspaceView } from "../../api/client";
import {
  sampleManyWorkspaces,
  sampleOrchestrator,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { Sidebar } from "./Sidebar";

function renderSidebar(
  props: Partial<React.ComponentProps<typeof Sidebar>> = {},
) {
  const handlers = {
    onSelectWorkspace: vi.fn(),
    onSelect: vi.fn(),
    onNewTask: vi.fn(),
    onNewWorkspace: vi.fn(),
    onOpenSwitcher: vi.fn(),
    onCloseWorkspace: vi.fn(),
    onSettings: vi.fn(),
  };
  render(
    <Sidebar
      workspaces={sampleTree}
      recent={["home-lab", "task-mgmt"]}
      selectedWorkspace="home-lab"
      selectedTaskId={null}
      selectedAgentId={null}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

// タスクの行と、その下に並ぶ行の読み上げの名前(aria-hidden の印を除いた textContent)
function rowsOf(taskName: string): string[] {
  const item = screen.getByRole("button", { name: new RegExp(`^${taskName}( |$)`) }).closest("li");
  if (!item) throw new Error(`${taskName} の li がありません`);
  return within(item)
    .getAllByRole("button")
    .map((b) => {
      const copy = b.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return copy.textContent ?? "";
    });
}

test("選んでいるオーケストレーター付きのタスクだけ、エージェントの行を並べ、オーケストレーターの行は作らない", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleOrchestrator.id });
  expect(rowsOf("unify-callback")).toEqual(["unify-callback 指揮 作業中 返事待ち 1", "br-cluster 返事待ち", "zitadel-tf 待機中"]);
  expect(screen.queryByText("オーケストレーター")).toBeNull();
});

test("選んでいないオーケストレーター付きのタスクには、エージェントの行を出さない", () => {
  renderSidebar();
  expect(rowsOf("unify-callback")).toEqual(["unify-callback 指揮 作業中 返事待ち 1"]);
  expect(screen.queryByRole("button", { name: /^br-cluster 返事待ち$/ })).toBeNull();
});

test("オーケストレーターの返事待ちも、タスクの行の件数に数える", () => {
  const workspaces: WorkspaceView[] = [
    {
      ...sampleTree[0],
      tasks: [
        {
          ...sampleTeamTask,
          agents: [{ ...sampleOrchestrator, status: "waiting" }, sampleTeamAgent, sampleTeamTask.agents[2]],
        },
      ],
    },
  ];
  renderSidebar({ workspaces });
  expect(rowsOf("unify-callback")).toEqual(["unify-callback 指揮 返事待ち 返事待ち 2"]);
});

test("ソロのタスクは 1 行で、押すと唯一のエージェントを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar();
  expect(rowsOf("fix-zitadel-login")).toEqual(["fix-zitadel-login ソロ・返事待ち"]);
  await user.click(screen.getByRole("button", { name: "fix-zitadel-login ソロ・返事待ち" }));
  expect(onSelect).toHaveBeenCalledWith(sampleTask, sampleTask.agents[0]);
});

test("オーケストレーター付きのタスクを押すとオーケストレーターを選ぶ", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderSidebar();
  await user.click(screen.getByRole("button", { name: "unify-callback 指揮 作業中 返事待ち 1" }));
  expect(onSelect).toHaveBeenCalledWith(sampleTeamTask, sampleOrchestrator);
});

test("ワークスペースが 7 つあるとアイコンは 5 つと「…」で、「…」で切り替えの一覧を開く", async () => {
  const user = userEvent.setup();
  const { onOpenSwitcher } = renderSidebar({ workspaces: sampleManyWorkspaces, recent: [] });
  expect(within(screen.getByRole("group", { name: "ワークスペース" })).getAllByRole("button")).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: "ワークスペースの一覧を開く" }));
  expect(onOpenSwitcher).toHaveBeenCalled();
});

test("5 つ以下なら「…」を出さない", () => {
  renderSidebar();
  expect(screen.queryByRole("button", { name: "ワークスペースの一覧を開く" })).toBeNull();
});

test("「<name> を閉じる」でそのワークスペースを閉じる", async () => {
  const user = userEvent.setup();
  const { onCloseWorkspace } = renderSidebar();
  await user.click(screen.getByRole("button", { name: "home-lab を閉じる" }));
  expect(onCloseWorkspace).toHaveBeenCalledWith("home-lab");
});

test("タスクが 0 件なら「タスクはまだありません」", () => {
  renderSidebar({ workspaces: [{ name: "home-lab", repos: [], tasks: [] }] });
  expect(screen.getByText("タスクはまだありません")).toBeTruthy();
});

test("ワークスペースが 0 件なら空の表示と「ワークスペースを作る」", async () => {
  const user = userEvent.setup();
  const { onNewWorkspace } = renderSidebar({ workspaces: [], selectedWorkspace: null });
  await user.click(screen.getByRole("button", { name: "ワークスペースを作る" }));
  expect(onNewWorkspace).toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "＋ 新しいタスク" }) as HTMLButtonElement).disabled).toBe(true);
});

test("選んだタスクの行とエージェントの行は 1 つの明るい塊に入り、エージェントを選んでもタスクの行は塊に残る", () => {
  renderSidebar({ selectedTaskId: sampleTeamTask.id, selectedAgentId: sampleTeamAgent.id });
  const block = screen.getByRole("button", { name: "unify-callback 指揮 作業中 返事待ち 1" }).closest("li");
  expect(block?.className).toContain("bg-selected");
  expect(within(block as HTMLElement).getByRole("button", { name: "br-cluster 返事待ち" }).getAttribute("aria-current")).toBe("true");
  // 選んでいないタスクは塊にならない
  expect(screen.getByRole("button", { name: "fix-zitadel-login ソロ・返事待ち" }).closest("li")?.className).not.toContain("bg-selected");
});

test("ソロのタスクの行には、エージェントの状態を文言で出す", () => {
  renderSidebar();
  expect(rowsOf("add-renovate")).toEqual(["add-renovate ソロ・作業中"]);
  expect(screen.getByText("ソロ・返事待ち").className).toContain("text-waiting");
  expect(screen.getByText("ソロ・作業中").className).toContain("text-ink-sub");
});

test("オーケストレーターのいるタスクの行の先頭に ◎ を置き、指揮の状態で色を変え、文言でも出す", () => {
  const idleTeam = {
    ...sampleTeamTask,
    agents: [{ ...sampleOrchestrator, status: "idle" }, { ...sampleTeamAgent, status: "idle" }],
  };
  const waitingTeam = {
    ...sampleTeamTask,
    id: "00000000-0000-4000-8000-000000000199",
    name: "wait-team",
    agents: [{ ...sampleOrchestrator, status: "waiting" }],
  };
  renderSidebar({ workspaces: [{ ...sampleTree[0], tasks: [idleTeam, waitingTeam] }] });

  // 返事待ちが無ければ、指揮の状態を見える文言で出す
  const idleRow = screen.getByRole("button", { name: "unify-callback 指揮 待機中" });
  expect(within(idleRow).getByText("指揮 待機中")).toBeTruthy();
  expect(within(idleRow).getByText("◎").className).toContain("text-idle");
  // 返事待ちがあれば件数を見せ、指揮の状態は読み上げにだけ入れる
  const waitingRow = screen.getByRole("button", { name: "wait-team 指揮 返事待ち 返事待ち 1" });
  expect(within(waitingRow).getByText("返事待ち 1")).toBeTruthy();
  expect(within(waitingRow).getByText("◎").className).toContain("text-waiting");
});
