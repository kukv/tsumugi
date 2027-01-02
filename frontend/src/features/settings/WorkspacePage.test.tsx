import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleTree } from "../../testing/samples";
import { WorkspacePage } from "./WorkspacePage";

const workspace = sampleTree[0];

test("spec の承認を押すとすぐに保存する", async () => {
  const user = userEvent.setup();
  const setSpecReview = vi.fn(async () => {});
  renderWithApi(
    <WorkspacePage workspace={workspace} onOpenDialog={() => {}} onOpenPolicy={() => {}} onDirtyChange={() => {}} />,
    { api: fakeApi({ setSpecReview }) },
  );
  await user.click(screen.getByRole("button", { name: "spec の承認: オン" }));
  await waitFor(() => expect(setSpecReview).toHaveBeenCalledWith("home-lab", false));
});

test("Windows のサンドボックスは切り替えられない", () => {
  renderWithApi(
    <WorkspacePage workspace={workspace} onOpenDialog={() => {}} onOpenPolicy={() => {}} onDirtyChange={() => {}} />,
    { platform: "windows" },
  );
  expect(screen.getByRole("button", { name: "サンドボックスなし" })).toHaveProperty("disabled", true);
});

test("方針を開く操作と、編集、名前変更、削除のダイアログをワークスペース名で指定する", async () => {
  const user = userEvent.setup();
  const onOpenDialog = vi.fn();
  const onOpenPolicy = vi.fn();
  renderWithApi(
    <WorkspacePage
      workspace={workspace}
      onOpenDialog={onOpenDialog}
      onOpenPolicy={onOpenPolicy}
      onDirtyChange={() => {}}
    />,
  );
  await user.click(screen.getByRole("button", { name: "方針を開く" }));
  expect(onOpenPolicy).toHaveBeenCalledWith("home-lab");
  await user.click(screen.getByRole("button", { name: "方針を編集" }));
  await user.click(screen.getByRole("button", { name: "名前を変更" }));
  await user.click(screen.getByRole("button", { name: "home-lab を削除" }));
  expect(onOpenDialog.mock.calls.flat()).toEqual([
    { kind: "editPolicy", name: "home-lab" },
    { kind: "renameWorkspace", name: "home-lab" },
    { kind: "closeWorkspace", name: "home-lab" },
  ]);
});

test("グループの追加と名前の変更はダイアログを開き、解除はすぐ外す", async () => {
  const user = userEvent.setup();
  const onOpenDialog = vi.fn();
  const removeGroup = vi.fn(async () => {});
  renderWithApi(
    <WorkspacePage
      workspace={workspace}
      onOpenDialog={onOpenDialog}
      onOpenPolicy={() => {}}
      onDirtyChange={() => {}}
    />,
    { api: fakeApi({ removeGroup }) },
  );
  await user.click(screen.getByRole("button", { name: "グループを追加" }));
  await user.click(screen.getByRole("button", { name: "認証まわり の名前を変更" }));
  expect(onOpenDialog.mock.calls.flat()).toEqual([
    { kind: "newGroup", workspace: "home-lab" },
    { kind: "renameGroup", workspace: "home-lab", groupId: "auth-group" },
  ]);
  await user.click(screen.getByRole("button", { name: "認証まわり を解除" }));
  await waitFor(() => expect(removeGroup).toHaveBeenCalledWith("home-lab", "auth-group"));
});
