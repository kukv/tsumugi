import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import { sampleLead, sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { WaitingMenu } from "./WaitingMenu";

async function open(workspaces: WorkspaceView[]) {
  const user = userEvent.setup();
  const onPick = vi.fn();
  render(
    <WaitingMenu machines={[{ machine: onlyLocal, workspaces }]} trigger={<button>開く</button>} onPick={onPick} />,
  );
  await user.click(screen.getByRole("button", { name: "開く" }));
  return { user, onPick, menu: within(screen.getByRole("dialog", { name: "対応待ち" })) };
}

test("全ワークスペースの返事待ちを、リードも含めて名前と場所で並べ、押すとその会話を選ぶ", async () => {
  const lead: AgentView = { ...sampleLead, status: "waiting" };
  const team: TaskView = { ...sampleTeamTask, workspace: "task-mgmt", agents: [lead] };
  const { user, onPick, menu } = await open([sampleTree[0], { ...sampleTree[1], tasks: [team] }]);

  expect(menu.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "warden-tf home-lab / fix-warden-login",
    "aurora home-lab / コールバックを揃える",
    "リード task-mgmt / コールバックを揃える",
  ]);

  await user.click(menu.getByRole("button", { name: /^リード/ }));
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("local", team, lead));
});

test("誰も待っていなければ、そう出す", async () => {
  const idle: TaskView = { ...sampleTask, agents: [{ ...sampleTask.agents[0], status: "idle" }] };
  const { menu } = await open([{ ...sampleTree[0], tasks: [idle] }]);
  expect(menu.getByText("対応待ちはありません")).toBeTruthy();
  expect(menu.queryByRole("button")).toBeNull();
});
