import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { TaskView } from "../../api/client";
import { sampleTask } from "../../testing/samples";
import { TaskMenu } from "./TaskMenu";

// メニューを開き、並んだ項目の名前と、押したときに呼ばれるものを返す
async function open(task: TaskView) {
  const user = userEvent.setup();
  const actions = { onRename: vi.fn(), onArchive: vi.fn(), onClose: vi.fn() };
  const moves = { onMove: vi.fn(), onNewGroup: vi.fn() };
  const groupsOf = () => [
    { id: "auth-group", title: "認証まわり" },
    { id: "other", title: "通知" },
  ];
  render(<TaskMenu task={task} trigger={<button>開く</button>} groupsOf={groupsOf} {...actions} {...moves} />);
  await user.click(screen.getByRole("button", { name: "開く" }));
  const menu = screen.getByRole("dialog", { name: task.title });
  return {
    user,
    actions,
    moves,
    names: within(menu)
      .getAllByRole("button")
      .map((b) => b.textContent),
  };
}

// エージェントを足すのはリードの仕事なので、「エージェントを追加」は無い
test("「名前を変更」「グループへ移動」「アーカイブ」「タスクを削除」の順に並ぶ", async () => {
  const { names } = await open(sampleTask);
  expect(names).toEqual(["名前を変更", "グループへ移動", "アーカイブ", "タスクを削除"]);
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

test("「グループへ移動」は小窓を閉じずに一覧を開き、今のグループに印を付ける", async () => {
  const { user, moves } = await open({ ...sampleTask, groupId: "auth-group" });
  await user.click(screen.getByRole("button", { name: "グループへ移動" }));
  const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
  expect([pressed("認証まわり"), pressed("通知"), pressed("未分類")]).toEqual(["true", "false", "false"]);
  await user.click(screen.getByRole("button", { name: "未分類" }));
  await waitFor(() => expect(moves.onMove).toHaveBeenCalledWith(expect.objectContaining({ id: sampleTask.id }), ""));
});

test("今のグループを選んでも移さない。無いグループを指すタスクは未分類に印を付ける", async () => {
  const { user, moves } = await open({ ...sampleTask, groupId: "gone" });
  await user.click(screen.getByRole("button", { name: "グループへ移動" }));
  expect(screen.getByRole("button", { name: "未分類" }).getAttribute("aria-pressed")).toBe("true");
  await user.click(screen.getByRole("button", { name: "未分類" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(moves.onMove).not.toHaveBeenCalled();
});

test("「新しいグループ」はそのタスクで呼ぶ", async () => {
  const { user, moves } = await open(sampleTask);
  await user.click(screen.getByRole("button", { name: "グループへ移動" }));
  await user.click(screen.getByRole("button", { name: "新しいグループ" }));
  await waitFor(() => expect(moves.onNewGroup).toHaveBeenCalledWith(sampleTask));
});
