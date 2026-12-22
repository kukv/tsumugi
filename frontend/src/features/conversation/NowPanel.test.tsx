import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError, type ItemView, type TaskView } from "../../api/client";
import { useNotice } from "../../app/notice";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestrator, sampleQuestion, sampleRunningTimeline, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { NowPanel } from "./NowPanel";

// 通知が出たかを見るための覗き窓
function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}

// ツリーを読んでいる画面(Shell)の代わり。取り直しの対象になる
function TreeProbe() {
  useTree();
  return null;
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

  await user.click(await screen.findByRole("button", { name: "br-cluster を許可" }));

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

  await user.click(await screen.findByRole("button", { name: "br-cluster を拒否" }));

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

  const card = (await screen.findByRole("button", { name: "br-cluster 作業中" })).closest("div") as HTMLElement;
  expect(await within(card).findByText("helm template を実行中…")).toBeTruthy();
});

test("作業中でない枚には、終わっていない作業が時系列に残っていても「を実行中…」を出さない", async () => {
  // どちらの時系列も、終わっていない helm template で終わる。br-cluster は停止中、zitadel-tf は作業中
  const task: TaskView = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) =>
      a.id === sampleTeamAgent.id ? { ...a, status: "stopped" } : a.role === "agent" ? { ...a, status: "working" } : a,
    ),
  };
  renderWithApi(<NowPanel task={task} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />, {
    api: fakeApi({ timeline: async () => sampleRunningTimeline }),
  });

  const working = (await screen.findByRole("button", { name: "zitadel-tf 作業中" })).closest("div") as HTMLElement;
  expect(await within(working).findByText("helm template を実行中…")).toBeTruthy();
  const stopped = screen.getByRole("button", { name: "br-cluster 停止中" }).closest("div") as HTMLElement;
  expect(within(stopped).queryByText(/を実行中…$/)).toBeNull();
});

test("成果と PR の下に「まだありません」", () => {
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  for (const name of ["成果", "PR"]) {
    const section = screen.getByRole("heading", { name }).parentElement as HTMLElement;
    expect(within(section).getByText("まだありません")).toBeTruthy();
  }
});

// 許可が済んだ形の時系列(取り直したあと)
function answered(items: ItemView[]): ItemView[] {
  return items.map((i) => (i.kind === "permission" ? { ...i, permission: "allow" } : i));
}

test("先に会話で答えた許可を押すと通知を出し、取り直して枚から許可が消える", async () => {
  const user = userEvent.setup();
  let done = false;
  const respondPermission = vi.fn(async () => {
    done = true;
    throw new ApiError("not_found", "見つかりません");
  });
  const timeline = vi.fn(async (id: string) => {
    const items = fakeApi().timeline(id);
    return done ? answered(await items) : items;
  });
  renderWithApi(
    <>
      <NoticeProbe />
      <NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
    </>,
    { api: fakeApi({ respondPermission, timeline }) },
  );

  await user.click(await screen.findByRole("button", { name: "br-cluster を許可" }));

  await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("見つかりません"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "br-cluster を許可" })).toBeNull());
});

test("許可が成功したら、時系列とツリーを取り直す", async () => {
  const user = userEvent.setup();
  const timeline = vi.fn((id: string) => fakeApi().timeline(id));
  const tree = vi.fn(() => fakeApi().tree());
  renderWithApi(
    <>
      <TreeProbe />
      <NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
    </>,
    { api: fakeApi({ timeline, tree }) },
  );
  await screen.findByRole("button", { name: "br-cluster を許可" });
  await waitFor(() => expect(tree).toHaveBeenCalled());
  const before = { timeline: timeline.mock.calls.length, tree: tree.mock.calls.length };

  await user.click(await screen.findByRole("button", { name: "br-cluster を許可" }));

  await waitFor(() => expect(timeline.mock.calls.length).toBeGreaterThan(before.timeline));
  await waitFor(() => expect(tree.mock.calls.length).toBeGreaterThan(before.tree));
});

test("質問待ちの枚は、質問の頭と「会話へ」だけを出す", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  renderWithApi(<NowPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={onOpen} />, {
    api: fakeApi({ timeline: async (id) => (id === sampleTeamAgent.id ? [sampleQuestion] : []) }),
  });

  expect(await screen.findByText("push したあと PR を作りますか？")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /を許可|を拒否/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "br-cluster の会話へ" }));
  expect(onOpen).toHaveBeenCalledWith(sampleTeamAgent);
});
