import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBlockers, sampleTask, sampleTeamTask } from "../../testing/samples";
import { CloseTaskDialog } from "./CloseTaskDialog";

test("閉じるで未 push があれば一覧を出し、closeTask を呼ばない", async () => {
  const closeTask = vi.fn(async () => {});
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={() => {}} onClosed={() => {}} />, {
    api: fakeApi({ checkClose: async () => sampleBlockers, closeTask }),
  });
  const dialog = await screen.findByRole("dialog", { name: "タスクを閉じる" });

  expect(await within(dialog).findByText("zitadel-tf")).toBeTruthy();
  expect(within(dialog).getByText("main.tf")).toBeTruthy();
  expect(within(dialog).getByText("variables.tf")).toBeTruthy();
  expect(within(dialog).getByText("未 push のコミット 2 件")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "タスクを閉じる" })).toBeNull();
  expect(closeTask).not.toHaveBeenCalled();
});

test("妨げが無ければ確かめてから closeTask を呼ぶ", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  const onClosed = vi.fn();
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={() => {}} onClosed={onClosed} />, {
    api: fakeApi({ closeTask }),
  });
  const dialog = await screen.findByRole("dialog", { name: "タスクを閉じる" });

  await user.click(await within(dialog).findByRole("button", { name: "タスクを閉じる" }));

  expect(closeTask).toHaveBeenCalledWith(sampleTask.id);
  expect(onClosed).toHaveBeenCalled();
});

test("確かめる文には表示名を出す", async () => {
  renderWithApi(<CloseTaskDialog task={sampleTeamTask} onOpenChange={() => {}} onClosed={() => {}} />);

  expect(await screen.findByText(/コールバックを揃える を閉じます/)).toBeTruthy();
});
