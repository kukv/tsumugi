import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBlockers, sampleTask, sampleTeamTask } from "../../testing/samples";
import { CloseTaskDialog } from "./CloseTaskDialog";

test("未 push があれば失う変更の一覧を出し、「破棄して削除」で discardTask だけを呼ぶ", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  const discardTask = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={onOpenChange} />, {
    api: fakeApi({ checkClose: async () => sampleBlockers, closeTask, discardTask }),
  });
  const dialog = await screen.findByRole("dialog", { name: "タスクを削除" });

  expect(await within(dialog).findByText("warden-tf")).toBeTruthy();
  expect(within(dialog).getByText("main.tf")).toBeTruthy();
  expect(within(dialog).getByText("variables.tf")).toBeTruthy();
  expect(within(dialog).getByText("未 push のコミット 2 件")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "タスクを削除" })).toBeNull();

  await user.click(within(dialog).getByRole("button", { name: "破棄して削除" }));
  expect(discardTask).toHaveBeenCalledWith(sampleTask.id);
  expect(closeTask).not.toHaveBeenCalled();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("確認のあとに変更が増えて断られたら、一覧を出し直す", async () => {
  const user = userEvent.setup();
  const checkClose = vi.fn<Api["checkClose"]>().mockResolvedValueOnce([]).mockResolvedValue(sampleBlockers);
  const closeTask = vi.fn(async () => {
    throw new ApiError("conflict", "未コミットの変更があります");
  });
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={() => {}} />, {
    api: fakeApi({ checkClose, closeTask }),
  });

  await user.click(await screen.findByRole("button", { name: "タスクを削除" }));

  expect(await screen.findByText("未 push のコミット 2 件")).toBeTruthy();
  expect(screen.getByRole("button", { name: "破棄して削除" })).toBeTruthy();
});

test("妨げが無ければ確かめてから closeTask を呼び、ダイアログを閉じる", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={onOpenChange} />, {
    api: fakeApi({ closeTask }),
  });
  const dialog = await screen.findByRole("dialog", { name: "タスクを削除" });

  await user.click(await within(dialog).findByRole("button", { name: "タスクを削除" }));

  expect(closeTask).toHaveBeenCalledWith(sampleTask.id);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("確かめる文には表示名を出す", async () => {
  renderWithApi(<CloseTaskDialog task={sampleTeamTask} onOpenChange={() => {}} />);

  expect(await screen.findByText(/コールバックを揃える を削除します/)).toBeTruthy();
});
