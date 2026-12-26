import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { TaskView } from "../../api/client";
import { sampleTask, sampleTeamTask } from "../../testing/samples";
import { TaskMenu } from "./TaskMenu";

// メニューを開き、並んだ項目の名前と、押したときに呼ばれるものを返す
async function open(task: TaskView) {
  const user = userEvent.setup();
  const actions = { onRename: vi.fn(), onAddAgent: vi.fn(), onClose: vi.fn() };
  render(<TaskMenu task={task} trigger={<button>開く</button>} {...actions} />);
  await user.click(screen.getByRole("button", { name: "開く" }));
  const menu = screen.getByRole("dialog", { name: task.title });
  return {
    user,
    actions,
    names: within(menu)
      .getAllByRole("button")
      .map((b) => b.textContent),
  };
}

test("ソロのタスクでは「名前を変える」「エージェントを追加」「タスクを閉じる」の順に並ぶ", async () => {
  const { names } = await open(sampleTask);
  expect(names).toEqual(["名前を変える", "エージェントを追加", "タスクを閉じる"]);
});

test("オーケストレーターのいるタスクには「エージェントを追加」が無い", async () => {
  const { names } = await open(sampleTeamTask);
  expect(names).toEqual(["名前を変える", "タスクを閉じる"]);
});

test.each([
  ["名前を変える", "onRename"],
  ["エージェントを追加", "onAddAgent"],
  ["タスクを閉じる", "onClose"],
] as const)("「%s」を押すと、そのタスクで %s だけを呼ぶ", async (name, called) => {
  const { user, actions } = await open(sampleTask);

  await user.click(screen.getByRole("button", { name }));

  await waitFor(() => expect(actions[called]).toHaveBeenCalledWith(sampleTask));
  for (const [key, fn] of Object.entries(actions)) expect(fn).toHaveBeenCalledTimes(key === called ? 1 : 0);
});
