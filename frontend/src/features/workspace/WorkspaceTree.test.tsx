import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestrator, sampleTask, sampleTeamTask } from "../../testing/samples";
import { WorkspaceTree } from "./WorkspaceTree";

function renderTree() {
  const onSelect = vi.fn();
  renderWithApi(
    <WorkspaceTree selectedAgentId={null} onSelect={onSelect} onNewTask={() => {}} onNewWorkspace={() => {}} />,
  );
  return { onSelect };
}

// タスクの行と、その下に並ぶ行の読み上げの名前
async function rowsOf(taskName: string): Promise<string[]> {
  const taskButton = await screen.findByRole("button", { name: taskName });
  const item = taskButton.closest("li");
  if (!item) throw new Error(`${taskName} の li がありません`);
  return within(item)
    .getAllByRole("button")
    .map((b) => b.textContent ?? "");
}

test("オーケストレーターのいるタスクは、先頭にオーケストレーターの行を出す", async () => {
  const user = userEvent.setup();
  const { onSelect } = renderTree();

  expect(await rowsOf("unify-callback")).toEqual([
    "unify-callback",
    "オーケストレーター 作業中",
    "br-cluster 返事待ち",
    "zitadel-tf 待機中",
  ]);
  // ソロのタスクにはオーケストレーターの行を出さない
  expect(await rowsOf("fix-zitadel-login")).toEqual(["fix-zitadel-login", "zitadel-tf 返事待ち"]);

  // タスクを押すとオーケストレーターを選ぶ。ソロでは唯一のエージェント
  await user.click(screen.getByRole("button", { name: "unify-callback" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleOrchestrator);
  await user.click(screen.getByRole("button", { name: "fix-zitadel-login" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTask, sampleTask.agents[0]);
});
