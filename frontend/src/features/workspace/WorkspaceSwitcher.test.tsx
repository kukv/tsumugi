import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { sampleTree } from "../../testing/samples";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

function renderSwitcher() {
  const handlers = {
    onOpenChange: vi.fn(),
    onPick: vi.fn(),
    onNewWorkspace: vi.fn(),
    onCloseWorkspace: vi.fn(),
  };
  render(<WorkspaceSwitcher open workspaces={sampleTree} recent={[]} {...handlers} />);
  return handlers;
}

test("「絞り込む」に打つと、名前の合うワークスペースだけ残る", async () => {
  const user = userEvent.setup();
  renderSwitcher();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  await user.type(screen.getByRole("textbox", { name: "絞り込む" }), "task");
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain("task-mgmt");
});

test("各行にタスク数と返事待ちの件数を出す", () => {
  renderSwitcher();
  const [home, task] = screen.getAllByRole("listitem");
  expect(home.textContent).toContain("タスク 3");
  expect(home.textContent).toContain("返事待ち 2");
  expect(task.textContent).toContain("タスク 1");
  expect(task.textContent).not.toContain("返事待ち");
});

test("行を押すと選んで閉じる", async () => {
  const user = userEvent.setup();
  const { onPick, onOpenChange } = renderSwitcher();
  await user.click(screen.getByRole("button", { name: /^task-mgmt タスク/ }));
  expect(onPick).toHaveBeenCalledWith("task-mgmt");
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("行の「閉じる…」でワークスペースを閉じる", async () => {
  const user = userEvent.setup();
  const { onCloseWorkspace, onPick } = renderSwitcher();
  const item = screen.getAllByRole("listitem")[0];
  await user.click(within(item).getByRole("button", { name: "home-lab を閉じる" }));
  expect(onCloseWorkspace).toHaveBeenCalledWith("home-lab");
  expect(onPick).not.toHaveBeenCalled();
});
