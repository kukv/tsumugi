import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Api } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestrator, sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { WorkspaceTree } from "./WorkspaceTree";

function renderTree(api?: Api) {
  const onSelect = vi.fn();
  const onAddAgent = vi.fn();
  renderWithApi(
    <WorkspaceTree
      selectedAgentId={null}
      onSelect={onSelect}
      onAddAgent={onAddAgent}
      onNewTask={() => {}}
      onNewWorkspace={() => {}}
    />,
    { api },
  );
  return { onSelect, onAddAgent };
}

// タスクの行と、その下に並ぶ行のボタンの読み上げの名前(文字の無いボタンは aria-label)
async function rowsOf(taskName: string): Promise<string[]> {
  const taskButton = await screen.findByRole("button", { name: taskName });
  const item = taskButton.closest("li");
  if (!item) throw new Error(`${taskName} の li がありません`);
  return within(item)
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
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
  // ソロのタスクにはオーケストレーターの行を出さない(タスクの行の右に「エージェントを追加」がある)
  expect(await rowsOf("fix-zitadel-login")).toEqual(["fix-zitadel-login", "エージェントを追加", "zitadel-tf 返事待ち"]);

  // タスクを押すとオーケストレーターを選ぶ。ソロでは唯一のエージェント
  await user.click(screen.getByRole("button", { name: "unify-callback" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTeamTask, sampleOrchestrator);
  await user.click(screen.getByRole("button", { name: "fix-zitadel-login" }));
  expect(onSelect).toHaveBeenLastCalledWith(sampleTask, sampleTask.agents[0]);
});

test("ソロのタスクの行にだけ「エージェントを追加」がある", async () => {
  const user = userEvent.setup();
  const tree = async () => [{ ...sampleTree[0], tasks: [sampleTask, sampleTeamTask] }];
  const { onSelect, onAddAgent } = renderTree(fakeApi({ tree }));

  await screen.findByRole("button", { name: "unify-callback" });
  const add = screen.getAllByRole("button", { name: "エージェントを追加" });
  expect(add).toHaveLength(1);
  expect(add[0].closest("li")).toBe(screen.getByRole("button", { name: "fix-zitadel-login" }).closest("li"));

  // 押してもタスクは選ばない(行のボタンの中に入れていない)
  await user.click(add[0]);
  expect(onAddAgent).toHaveBeenCalledWith(sampleTask);
  expect(onSelect).not.toHaveBeenCalled();
});

test("キーボードでタスクの行から「エージェントを追加」に進める", async () => {
  const user = userEvent.setup();
  const tree = async () => [{ ...sampleTree[0], tasks: [sampleTask] }];
  const { onAddAgent } = renderTree(fakeApi({ tree }));

  await user.click(await screen.findByRole("button", { name: "fix-zitadel-login" }));
  await user.tab();
  // 見えない間も hidden にしない(Tab で届く)
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "エージェントを追加" }));
  await user.keyboard("{Enter}");
  expect(onAddAgent).toHaveBeenCalledWith(sampleTask);
});

test("「エージェントを追加」は、どのタスクのものかを説明として読ませる", async () => {
  renderTree();

  await screen.findByRole("button", { name: "fix-zitadel-login" });
  // 説明(aria-describedby の先)の文。同じ名前のボタンが並んでも、タスク名で区別できる
  const descriptions = screen.getAllByRole("button", { name: "エージェントを追加" }).map((b) => {
    const id = b.getAttribute("aria-describedby");
    return id ? document.getElementById(id)?.textContent : undefined;
  });
  // sampleTree のソロのタスク
  expect(descriptions).toEqual(["fix-zitadel-login", "add-renovate", "feat/login"]);
});
