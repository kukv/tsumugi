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

const warning = "サブモジュールの中の変更は確かめていません。コミットや push をしていない変更があると、失われます。";
const noteOnly = { agent: "docs", worktree: "/w/docs", uncommitted: [], unpushed: 0, submodules: true };

test("注意だけなら、注意を出して closeTask を呼ぶ", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={() => {}} />, {
    api: fakeApi({ checkClose: async () => [noteOnly], closeTask }),
  });

  expect(await screen.findByText(warning)).toBeTruthy();
  expect(screen.getByText("docs")).toBeTruthy();
  expect(screen.queryByText(/破棄します/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "タスクを削除" }));
  expect(closeTask).toHaveBeenCalledWith(sampleTask.id);
});

test("変更もあれば、一覧と注意の両方を出して「破棄して削除」", async () => {
  renderWithApi(<CloseTaskDialog task={sampleTask} onOpenChange={() => {}} />, {
    api: fakeApi({ checkClose: async () => [...sampleBlockers, noteOnly] }),
  });

  expect(await screen.findByText(warning)).toBeTruthy();
  expect(screen.getByText("main.tf")).toBeTruthy();
  expect(screen.getByRole("button", { name: "破棄して削除" })).toBeTruthy();
});
