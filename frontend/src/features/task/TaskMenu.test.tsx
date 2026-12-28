import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { TaskView } from "../../api/client";
import { renderWithApi } from "../../testing/render";
import { sampleTask } from "../../testing/samples";
import { TaskMenu } from "./TaskMenu";

// メニューを開き、並んだ項目の名前と、押したときに呼ばれるものを返す
async function open(task: TaskView) {
  const user = userEvent.setup();
  const actions = { onRename: vi.fn(), onArchive: vi.fn(), onClose: vi.fn() };
  renderWithApi(<TaskMenu task={task} trigger={<button>開く</button>} {...actions} />);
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

// エージェントを足すのはリードの仕事なので、「エージェントを追加」は無い
test("「名前を変更」「アーカイブ」「タスクを削除」の順に並ぶ", async () => {
  const { names } = await open(sampleTask);
  expect(names).toEqual(["名前を変更", "アーカイブ", "タスクを削除"]);
});

test.each([
  ["名前を変更", "onRename"],
  ["アーカイブ", "onArchive"],
  ["タスクを削除", "onClose"],
] as const)("「%s」を押すと、そのタスクで %s だけを呼ぶ", async (name, called) => {
  const { user, actions } = await open(sampleTask);

  await user.click(screen.getByRole("button", { name }));

  await waitFor(() => expect(actions[called]).toHaveBeenCalledWith(sampleTask));
  for (const [key, fn] of Object.entries(actions)) expect(fn).toHaveBeenCalledTimes(key === called ? 1 : 0);
});
