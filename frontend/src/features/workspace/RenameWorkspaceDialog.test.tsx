import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleTree } from "../../testing/samples";
import { RenameWorkspaceDialog } from "./RenameWorkspaceDialog";

const workspace = { ...sampleTree[0], title: "自宅" };

function open(renameWorkspace = vi.fn<Api["renameWorkspace"]>(async () => {})) {
  const onOpenChange = vi.fn();
  renderWithApi(<RenameWorkspaceDialog workspace={workspace} onOpenChange={onOpenChange} />, {
    api: fakeApi({ renameWorkspace }),
  });
  return { user: userEvent.setup(), renameWorkspace, onOpenChange };
}

const field = () => screen.getByRole("textbox", { name: "名前" });

test("今の名前が全部選ばれて入り、打って Enter で、作ったときの名前を指して変えて閉じる", async () => {
  const { user, renameWorkspace, onOpenChange } = open();
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field()).toHaveProperty("value", "自宅");
  await user.keyboard(" 家 {Enter}");
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(renameWorkspace.mock.calls).toEqual([["home-lab", "家"]]);
});

test("変えずに決めたら、呼ばずに閉じる", async () => {
  const { user, renameWorkspace, onOpenChange } = open();
  await user.click(screen.getByRole("button", { name: "変更" }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(renameWorkspace).not.toHaveBeenCalled();
});

test("空白だけなら決められない", async () => {
  const { user, renameWorkspace, onOpenChange } = open();
  await user.clear(field());
  await user.type(field(), "  {Enter}");
  expect(screen.getByRole("button", { name: "変更" })).toHaveProperty("disabled", true);
  expect(renameWorkspace).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

test("失敗したら、閉じずに理由を欄の下に出し、打ち直すと消える", async () => {
  const message = "同じ名前のワークスペースがあります: task-mgmt";
  const { user, onOpenChange } = open(vi.fn(() => Promise.reject(new ApiError("conflict", message))));
  await user.clear(field());
  await user.type(field(), "task-mgmt{Enter}");
  expect(await screen.findByText(message)).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
  await user.type(field(), "2");
  expect(screen.queryByText(message)).toBeNull();
});
