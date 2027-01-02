import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { sampleLead, sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { WaitingList } from "./WaitingList";

function open(workspaces: WorkspaceView[]) {
  const onPick = vi.fn();
  render(<WaitingList workspaces={workspaces} onPick={onPick} />);
  return { user: userEvent.setup(), onPick };
}

test("全ワークスペースの返事待ちを、リードも含めて名前と場所で並べ、押すとその会話を選ぶ", async () => {
  const lead: AgentView = { ...sampleLead, status: "waiting" };
  const team: TaskView = { ...sampleTeamTask, workspace: "task-mgmt", agents: [lead] };
  const { user, onPick } = open([sampleTree[0], { ...sampleTree[1], tasks: [team] }]);
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "warden-tf home-lab / fix-warden-login",
    "aurora home-lab / コールバックを揃える",
    "リード task-mgmt / コールバックを揃える",
  ]);
  await user.click(screen.getByRole("button", { name: /^リード/ }));
  expect(onPick).toHaveBeenCalledWith(team, lead);
});

test("誰も待っていなければ、そう出す", () => {
  const idle: TaskView = { ...sampleTask, agents: [{ ...sampleTask.agents[0], status: "idle" }] };
  open([{ ...sampleTree[0], tasks: [idle] }]);
  expect(screen.getByText("対応待ちはありません")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
