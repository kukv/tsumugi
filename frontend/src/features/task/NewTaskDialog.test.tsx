import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError, type CreateTaskInput, type TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleTask, sampleTree } from "../../testing/samples";
import { NewTaskDialog } from "./NewTaskDialog";

test("need_base のエラーでデフォルトブランチを選び直して作れる", async () => {
  const user = userEvent.setup();
  const createTask = vi
    .fn<(input: CreateTaskInput) => Promise<TaskView>>()
    .mockRejectedValueOnce(new ApiError("need_base", "デフォルトブランチが分かりません", ["main", "develop"]))
    .mockResolvedValueOnce(sampleTask);
  const onCreated = vi.fn();
  const tree = vi.fn(async () => sampleTree);
  renderWithApi(<NewTaskDialog open onOpenChange={() => {}} onCreated={onCreated} />, {
    api: fakeApi({ createTask, tree }),
  });
  // ワークスペースの一覧を読み終えてから欄を出す
  const name = await screen.findByRole("textbox", { name: "タスク名" });
  const dialog = screen.getByRole("dialog", { name: "新しいタスク" });

  await user.type(name, "fix-zitadel-login");
  await user.click(await within(dialog).findByRole("radio", { name: "github.com/kukv/zitadel-tf" }));
  await user.type(within(dialog).getByRole("textbox", { name: "最初の指示" }), "redirect_uris を直して");
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [{ repo: "github.com/kukv/zitadel-tf", base: "" }],
    firstMessage: "redirect_uris を直して",
  });
  const bases = await within(dialog).findByRole("radiogroup", { name: "元にするブランチ" });
  // 失敗しても、作られたかもしれないのでツリーを取り直す
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(within(dialog).getByText("デフォルトブランチが分かりません")).toBeTruthy();

  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [{ repo: "github.com/kukv/zitadel-tf", base: "develop" }],
    firstMessage: "redirect_uris を直して",
  });
});
