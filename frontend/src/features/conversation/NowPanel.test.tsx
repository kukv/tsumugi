import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError, type TaskView } from "../../api/client";
import { useNotice } from "../../app/notice";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestrator, sampleRunningTimeline, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { NowPanel } from "./NowPanel";

// 通知が出たかを見るための覗き窓
function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}

const waitingOrchestratorTask: TaskView = {
  ...sampleTeamTask,
  agents: sampleTeamTask.agents.map((a) => (a.role === "orchestrator" ? { ...a, status: "waiting" } : a)),
};

function cards() {
  return screen.getAllByRole("button", { name: /(返事待ち|待機中|作業中|停止中) *$/ });
}

test("オーケストレーターの会話を見ているとき、枚はエージェントだけで返事待ちが先頭、指揮は無い", async () => {
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  await screen.findByText(/^Bash gh pr create/);
  expect(cards().map((b) => b.textContent)).toEqual(["br-cluster 返事待ち", "zitadel-tf 待機中"]);
  expect(screen.queryByRole("button", { name: /^指揮/ })).toBeNull();
});

test("許可で respondPermission(agentId, requestId, true) を呼ぶ", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />, {
    api: fakeApi({ respondPermission }),
  });

  await user.click(await screen.findByRole("button", { name: "許可" }));

  expect(respondPermission).toHaveBeenCalledWith(sampleTeamAgent.id, "req_21", true);
});

test("respondPermission が失敗したら、通知にその理由を出す", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {
    throw new ApiError("not_found", "見つかりません");
  });
  renderWithApi(
    <>
      <NoticeProbe />
      <NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
    </>,
    { api: fakeApi({ respondPermission }) },
  );

  await user.click(await screen.findByRole("button", { name: "拒否" }));

  await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("見つかりません"));
});

test("エージェントの会話を見ていてオーケストレーターが返事待ちなら、先頭に指揮の枚が出る", async () => {
  renderWithApi(<NowPanel task={waitingOrchestratorTask} currentAgentId={sampleTeamAgent.id} onOpen={() => {}} />);

  await screen.findByText(/^Bash gh pr create/);
  expect(cards()[0].textContent).toBe("指揮 返事待ち");
});

test("名前のボタンでそのエージェントを開く", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={onOpen} />);

  await user.click(await screen.findByRole("button", { name: "br-cluster 返事待ち" }));

  expect(onOpen).toHaveBeenCalledWith(sampleTeamAgent);
});

test("作業中の枚に、いま動いている作業を出す", async () => {
  const task: TaskView = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) => (a.id === sampleTeamAgent.id ? { ...a, status: "working" } : a)),
  };
  renderWithApi(<NowPanel task={task} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />, {
    api: fakeApi({ timeline: async () => sampleRunningTimeline }),
  });

  expect((await screen.findAllByText("helm template を実行中…")).length).toBeGreaterThan(0);
});

test("成果と PR の下に「まだありません」", () => {
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  for (const name of ["成果", "PR"]) {
    const section = screen.getByRole("heading", { name }).parentElement as HTMLElement;
    expect(within(section).getByText("まだありません")).toBeTruthy();
  }
});
