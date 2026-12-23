import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError, type TaskView, type WorkspaceView } from "../../api/client";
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

const emptyWs: WorkspaceView = { name: "empty-ws", dir: "/Users/me/dev/workspaces/empty-ws", repos: [], tasks: [] };
// home-lab にはタスクが 3 つある
const homeLab = sampleTree[0];

function renderSheet(workspace: WorkspaceView, api = fakeApi()) {
  const onClosed = vi.fn();
  const onOpenTask = vi.fn();
  const onOpenChange = vi.fn();
  renderWithApi(
    <>
      <CloseWorkspaceSheet workspace={workspace} onOpenChange={onOpenChange} onOpenTask={onOpenTask} onClosed={onClosed} />
      <NoticeProbe />
    </>,
    { api },
  );
  const sheet = () => screen.getByRole("dialog", { name: `${workspace.name} を閉じますか?` });
  return { onClosed, onOpenTask, onOpenChange, sheet };
}

test("タスクが無ければ閉じられ、ディレクトリも消す", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet(emptyWs, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }));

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

  expect(await within(sheet()).findByText("zitadel-tf: 未コミットの変更 2 ファイル")).toBeTruthy();
  expect(within(sheet()).getByText("zitadel-tf: 未 push のコミット 2")).toBeTruthy();
  expect((within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  await user.click(await within(sheet()).findByRole("button", { name: "閉じられる 2 件だけ閉じる" }));

  await waitFor(() => expect(closeTask).toHaveBeenCalledTimes(2));
  expect(closeTask).toHaveBeenCalledWith(homeLab.tasks[1].id);
  expect(closeTask).toHaveBeenCalledWith(homeLab.tasks[2].id);
  expect(closeTask).not.toHaveBeenCalledWith(sampleTask.id);
  expect(closeWorkspace).not.toHaveBeenCalled();

  await user.click(within(sheet()).getByRole("button", { name: "そのタスクを開く（fix-zitadel-login）" }));
  expect(onOpenTask).toHaveBeenCalledWith(sampleTask);
});

test("ターミナルで操作中のエージェントがいるタスクは、妨げが無くても閉じられるに数えない", async () => {
  const terminal: TaskView = { ...sampleTask, agents: [{ ...sampleTask.agents[0], status: "terminal" }] };
  const { sheet } = renderSheet({ ...homeLab, tasks: [terminal, ...homeLab.tasks.slice(1)] });

  expect(await within(sheet()).findByText("zitadel-tf がターミナルで操作中")).toBeTruthy();
  expect(await within(sheet()).findByRole("button", { name: "閉じられる 2 件だけ閉じる" })).toBeTruthy();
  expect((within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("チェックを外して閉じると、ディレクトリを残す", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet(emptyWs, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("checkbox", { name: "/Users/me/dev/workspaces/empty-ws も消す" }));
  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }));

  await waitFor(() => expect(onClosed).toHaveBeenCalled());
  expect(closeWorkspace).toHaveBeenCalledWith("empty-ws", false);
});

test("途中で失敗すると理由を出し、押し直せる", async () => {
  const user = userEvent.setup();
  const closeTask = vi
    .fn<(taskId: string) => Promise<void>>()
    .mockRejectedValueOnce(new ApiError("conflict", "途中で止まりました。もう一度閉じてください"))
    .mockResolvedValue(undefined);
  const closeWorkspace = vi.fn(async () => ({ dirKept: false, dir: "" }));
  const { onClosed, sheet } = renderSheet({ ...homeLab, tasks: [sampleTask] }, fakeApi({ closeTask, closeWorkspace }));

  const closeButton = await within(sheet()).findByRole("button", { name: "ワークスペースを閉じる" });
  await waitFor(() => expect((closeButton as HTMLButtonElement).disabled).toBe(false));
  await user.click(closeButton);

  expect(await within(sheet()).findByText("途中で止まりました。もう一度閉じてください")).toBeTruthy();
  expect(closeWorkspace).not.toHaveBeenCalled();
  expect(onClosed).not.toHaveBeenCalled();

  const again = within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }) as HTMLButtonElement;
  await waitFor(() => expect(again.disabled).toBe(false));
  await user.click(again);

  await waitFor(() => expect(onClosed).toHaveBeenCalledWith("home-lab"));
  expect(closeWorkspace).toHaveBeenCalledWith("home-lab", true);
});

test("ディレクトリにほかのファイルがあって残したときは、通知で知らせる", async () => {
  const user = userEvent.setup();
  const closeWorkspace = vi.fn(async () => ({ dirKept: true, dir: "/Users/me/dev/workspaces/home-lab" }));
  const { sheet } = renderSheet({ ...emptyWs, name: "home-lab" }, fakeApi({ closeWorkspace }));

  await user.click(within(sheet()).getByRole("button", { name: "ワークスペースを閉じる" }));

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

  await user.click(await within(sheet()).findByRole("button", { name: "閉じられる 2 件だけ閉じる" }));
  await waitFor(() => expect(closeTask).toHaveBeenCalled());

  await user.keyboard("{Escape}");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
  expect((within(sheet()).getByRole("button", { name: "キャンセル" }) as HTMLButtonElement).disabled).toBe(true);
  const openTask = within(sheet()).getByRole("button", { name: "そのタスクを開く（fix-zitadel-login）" }) as HTMLButtonElement;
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
