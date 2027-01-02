import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleTree } from "../../testing/samples";
import { GroupDialog } from "./GroupDialog";

const [workspace] = sampleTree;

function open(api: Partial<Api>, group?: { id: string; title: string }) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  renderWithApi(<GroupDialog workspace={workspace} group={group} onOpenChange={onOpenChange} onSaved={onSaved} />, {
    api: fakeApi(api),
  });
  return { user: userEvent.setup(), onOpenChange, onSaved };
}

test("名前を入れて作ると、作ったグループの ID を渡して閉じる", async () => {
  const createGroup = vi.fn(async () => ({ id: "made", title: "通知" }));
  const { user, onSaved, onOpenChange } = open({ createGroup });
  await user.type(screen.getByRole("textbox", { name: "名前" }), " 通知 {Enter}");
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("made"));
  expect(createGroup).toHaveBeenCalledWith("home-lab", "通知");
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("名前の変更は今の名前から始め、断られた理由を欄の下に出す", async () => {
  const renameGroup = vi.fn(async () => {
    throw new ApiError("conflict", "同じ名前のグループがあります: 通知");
  });
  const { user, onOpenChange } = open({ renameGroup }, { id: "auth-group", title: "認証まわり" });
  const field = screen.getByRole("textbox", { name: "名前" });
  expect(field).toHaveProperty("value", "認証まわり");
  await user.clear(field);
  await user.type(field, "通知{Enter}");
  expect(await screen.findByText("同じ名前のグループがあります: 通知")).toBeTruthy();
  expect(renameGroup).toHaveBeenCalledWith("home-lab", "auth-group", "通知");
  expect(onOpenChange).not.toHaveBeenCalled();
});
