import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError, type WorkspaceView } from "../../api/client";
import { clearNotice, useNotice } from "../../app/notice";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBlockers, sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { CloseWorkspaceSheet } from "./CloseWorkspaceSheet";

beforeEach(() => clearNotice());

// 通知が出たかを見るための覗き窓
function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}

const emptyWs: WorkspaceView = {
  name: "empty-ws",
  title: "empty-ws",
  dir: "/Users/me/dev/workspaces/empty-ws",
  repos: [],
  specReview: true,
  sandbox: true,
  groups: [],
  tasks: [],
  archivedTasks: [],
};
// home-lab にはタスクが 3 つある
const homeLab = sampleTree[0];

function renderSheet(workspace: WorkspaceView, api = fakeApi()) {
  const onClosed = vi.fn();
  const onOpenTask = vi.fn();
  const onOpenChange = vi.fn();
  renderWithApi(
    <>
      <CloseWorkspaceSheet
        workspace={workspace}
        onOpenChange={onOpenChange}
        onOpenTask={onOpenTask}
        onClosed={onClosed}
      />
      <NoticeProbe />
    </>,
    { api },
  );
  const sheet = () => screen.getByRole("dialog", { name: `${workspace.title} を削除しますか?` });
  return { onClosed, onOpenTask, onOpenChange, sheet };
}

test("タスクが無ければ閉じられ、ディレクトリも消す", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet(emptyWs, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを削除" }));

  await waitFor(() => expect(onClosed).toHaveBeenCalledWith("empty-ws"));
  expect(closeWorkspace).toHaveBeenCalledWith("empty-ws", true);
});

test("止まるタスクがあれば閉じられず、閉じられるものだけを閉じられる", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const api = fakeApi({
    checkClose: async (taskId) => (taskId === sampleTask.id ? sampleBlockers : []),
    closeTask,
    closeWorkspace,
  });
  const { onOpenTask, sheet } = renderSheet(homeLab, api);

  expect(await within(sheet()).findByText("warden-tf: 未コミットの変更 2 ファイル")).toBeTruthy();
  expect(within(sheet()).getByText("warden-tf: 未 push のコミット 2")).toBeTruthy();
  expect((within(sheet()).getByRole("button", { name: "ワークスペースを削除" }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  await user.click(await within(sheet()).findByRole("button", { name: "削除できる 2 件だけ削除" }));

  await waitFor(() => expect(closeTask).toHaveBeenCalledTimes(2));
  expect(closeTask).toHaveBeenCalledWith(homeLab.tasks[1].id);
  expect(closeTask).toHaveBeenCalledWith(homeLab.tasks[2].id);
  expect(closeTask).not.toHaveBeenCalledWith(sampleTask.id);
  expect(closeWorkspace).not.toHaveBeenCalled();

  await user.click(within(sheet()).getByRole("button", { name: "そのタスクを開く（fix-warden-login）" }));
  expect(onOpenTask).toHaveBeenCalledWith(sampleTask);
});

test("チェックを外して閉じると、ディレクトリを残す", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet(emptyWs, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("checkbox", { name: "/Users/me/dev/workspaces/empty-ws も削除" }));
  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを削除" }));

  await waitFor(() => expect(onClosed).toHaveBeenCalled());
  expect(closeWorkspace).toHaveBeenCalledWith("empty-ws", false);
});

test("途中で失敗すると理由を出し、押し直せる", async () => {
  const user = userEvent.setup();
  const closeTask = vi
    .fn<(taskId: string) => Promise<void>>()
    .mockRejectedValueOnce(new ApiError("conflict", "途中で停止しました。もう一度削除してください"))
    .mockResolvedValue(undefined);
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet({ ...homeLab, tasks: [sampleTask] }, fakeApi({ closeTask, closeWorkspace }));

  const closeButton = await within(sheet()).findByRole("button", { name: "ワークスペースを削除" });
  await waitFor(() => expect((closeButton as HTMLButtonElement).disabled).toBe(false));
  await user.click(closeButton);

  expect(await within(sheet()).findByText("途中で停止しました。もう一度削除してください")).toBeTruthy();
  expect(closeWorkspace).not.toHaveBeenCalled();
  expect(onClosed).not.toHaveBeenCalled();

  const again = within(sheet()).getByRole("button", { name: "ワークスペースを削除" }) as HTMLButtonElement;
  await waitFor(() => expect(again.disabled).toBe(false));
  await user.click(again);

  await waitFor(() => expect(onClosed).toHaveBeenCalledWith("home-lab"));
  expect(closeWorkspace).toHaveBeenCalledWith("home-lab", true);
});

test("ディレクトリにほかのファイルがあって残したときは、通知で知らせる", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: true, dir: "/Users/me/dev/workspaces/home-lab" }));
  const { sheet } = renderSheet({ ...emptyWs, name: "home-lab" }, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを削除" }));

  expect(
    await screen.findByText("/Users/me/dev/workspaces/home-lab にほかのファイルがあるため、ディレクトリは残しました"),
  ).toBeTruthy();
});

test("閉じている途中は、Escape でも「キャンセル」でも「そのタスクを開く」でも閉じない", async () => {
  const user = userEvent.setup();
  // 終わらない closeTask で、閉じている途中のままにする
  const closeTask = vi.fn(() => new Promise<void>(() => {}));
  const api = fakeApi({
    checkClose: async (taskId) => (taskId === sampleTask.id ? sampleBlockers : []),
    closeTask,
  });
  const { onOpenChange, onOpenTask, sheet } = renderSheet(homeLab, api);

  await user.click(await within(sheet()).findByRole("button", { name: "削除できる 2 件だけ削除" }));
  await waitFor(() => expect(closeTask).toHaveBeenCalled());

  await user.keyboard("{Escape}");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
  expect((within(sheet()).getByRole("button", { name: "キャンセル" }) as HTMLButtonElement).disabled).toBe(true);
  const openTask = within(sheet()).getByRole("button", {
    name: "そのタスクを開く（fix-warden-login）",
  }) as HTMLButtonElement;
  expect(openTask.disabled).toBe(true);
  await user.click(openTask);
  expect(onOpenTask).not.toHaveBeenCalled();
});

test("タスクは表示名で出す", async () => {
  const api = fakeApi({ checkClose: async () => sampleBlockers });
  const { sheet } = renderSheet({ ...homeLab, tasks: [sampleTeamTask] }, api);

  expect(await within(sheet()).findByRole("button", { name: "そのタスクを開く（コールバックを揃える）" })).toBeTruthy();
  expect(within(sheet()).getByText("コールバックを揃える")).toBeTruthy();
});

test("破棄にチェックを入れると、変更の残るタスクは破棄し、アーカイブ済みも含めて全部消してから閉じる", async () => {
  const user = userEvent.setup();
  const closeTask = vi.fn(async () => {});
  const discardTask = vi.fn(async () => {});
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const api = fakeApi({
    checkClose: async (taskId) => (taskId === sampleTask.id ? sampleBlockers : []),
    closeTask,
    discardTask,
    closeWorkspace,
  });
  const { onClosed, sheet } = renderSheet({ ...homeLab, tasks: [sampleTeamTask], archivedTasks: [sampleTask] }, api);

  const discard = await within(sheet()).findByRole("checkbox", { name: "未コミット・未 push の変更も破棄" });
  const remove = within(sheet()).getByRole("button", { name: "ワークスペースを削除" });
  expect(remove).toHaveProperty("disabled", true);
  // アーカイブ済みは会話を開けない
  expect(within(sheet()).queryByRole("button", { name: /そのタスクを開く/ })).toBeNull();

  await user.click(discard);
  await waitFor(() => expect(remove).toHaveProperty("disabled", false));
  await user.click(remove);

  await waitFor(() => expect(onClosed).toHaveBeenCalledWith("home-lab"));
  expect(discardTask.mock.calls).toEqual([[sampleTask.id]]);
  expect(closeTask.mock.calls).toEqual([[sampleTeamTask.id]]);
});

test("変更の残るタスクが無ければ、破棄のチェックを出さない", async () => {
  const { sheet } = renderSheet(homeLab);
  expect((await within(sheet()).findAllByText("削除できます")).length).toBe(3);
  expect(within(sheet()).queryByRole("checkbox", { name: /破棄/ })).toBeNull();
});

test("注意だけのタスクは、注意を出したまま削除でき、変更ありにしない", async () => {
  const blockers = [{ agent: "docs", worktree: "/w", uncommitted: [], unpushed: 0, submodules: true }];
  const api = fakeApi({ checkClose: async (taskId) => (taskId === sampleTask.id ? blockers : []) });
  const { sheet } = renderSheet(homeLab, api);

  expect(await within(sheet()).findByText(/^docs: サブモジュールの中の変更は確かめていません。/)).toBeTruthy();
  expect(within(sheet()).getAllByText("削除できます").length).toBe(3);
  expect(within(sheet()).queryByRole("button", { name: /そのタスクを開く/ })).toBeNull();
  expect(within(sheet()).queryByRole("checkbox", { name: /破棄/ })).toBeNull();
  expect(within(sheet()).getByRole("button", { name: "ワークスペースを削除" })).toHaveProperty("disabled", false);
});
