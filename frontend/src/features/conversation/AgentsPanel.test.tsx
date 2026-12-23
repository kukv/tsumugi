import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError, type ItemView, type TaskView } from "../../api/client";
import { useNotice } from "../../app/notice";
import { fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  sampleOrchestratedTask,
  sampleOrchestrator,
  sampleQuestion,
  sampleRunningTimeline,
  sampleTeamAgent,
  sampleTeamAgentTimeline,
  sampleTeamTask,
} from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { AgentsPanel } from "./AgentsPanel";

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
  return screen.getAllByRole("button", { name: /^\S+ (返事待ち|待機中|作業中|停止中)/ });
}

test("オーケストレーターの会話を見ているとき、枚はエージェントだけで返事待ちが先頭、指揮は無い", async () => {
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  await screen.findByText(/^Bash gh pr create/);
  expect(cards().map((b) => b.textContent?.trim())).toEqual(["br-cluster 返事待ち unify-callback", "zitadel-tf 待機中 unify-callback"]);
  expect(screen.queryByRole("button", { name: /^指揮/ })).toBeNull();
});

test.each([
  ["許可", true],
  ["拒否", false],
])("「%s」で respondPermission(agentId, requestId, %s) を 1 回だけ呼び、会話は開かない", async (name, allow) => {
  const user = userEvent.setup();
  // 返事が終わらないあいだに、もう一度押す
  const respondPermission = vi.fn(pending);
  const onOpen = vi.fn();
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={onOpen} />, {
    api: fakeApi({ respondPermission }),
  });

  const button = await screen.findByRole("button", { name: `br-cluster を${name}` });
  expect(button).toHaveProperty("disabled", false);
  await user.click(button);
  await waitFor(() => expect(button).toHaveProperty("disabled", true));
  await user.click(button);

  expect(respondPermission.mock.calls).toEqual([[sampleTeamAgent.id, "req_21", allow]]);
  expect(onOpen).not.toHaveBeenCalled();
});

test("respondPermission が失敗したら、通知にその理由を出す", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {
    throw new ApiError("not_found", "見つかりません");
  });
  renderWithApi(
    <>
      <NoticeProbe />
      <AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
    </>,
    { api: fakeApi({ respondPermission }) },
  );

  await user.click(await screen.findByRole("button", { name: "br-cluster を拒否" }));

  await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("見つかりません"));
});

test("エージェントの会話を見ていてオーケストレーターが返事待ちなら、先頭に指揮の枚が出る", async () => {
  renderWithApi(<AgentsPanel task={waitingOrchestratorTask} currentAgentId={sampleTeamAgent.id} onOpen={() => {}} />);

  expect(cards()[0].textContent?.trim()).toBe("指揮 返事待ち");
});

test("枚を押すと、そのエージェントを開く", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={onOpen} />);

  await user.click(await screen.findByRole("button", { name: /^br-cluster 返事待ち/ }));

  expect(onOpen).toHaveBeenCalledWith(sampleTeamAgent);
});

test("作業中の枚に、いま動いている作業を出す", async () => {
  const task: TaskView = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) => (a.id === sampleTeamAgent.id ? { ...a, status: "working" } : a)),
  };
  renderWithApi(<AgentsPanel task={task} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />, {
    api: fakeApi({ timeline: async () => sampleRunningTimeline }),
  });

  const card = (await screen.findByRole("button", { name: /^br-cluster 作業中/ })).closest("div") as HTMLElement;
  expect(await within(card).findByText("helm template を実行中")).toBeTruthy();
});

test("作業中でない枚には、終わっていない作業が時系列に残っていても「を実行中」を出さない", async () => {
  // どちらの時系列も、終わっていない helm template で終わる。br-cluster は停止中、zitadel-tf は作業中
  const task: TaskView = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) =>
      a.id === sampleTeamAgent.id ? { ...a, status: "stopped" } : a.role === "agent" ? { ...a, status: "working" } : a,
    ),
  };
  renderWithApi(<AgentsPanel task={task} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />, {
    api: fakeApi({ timeline: async () => sampleRunningTimeline }),
  });

  const working = (await screen.findByRole("button", { name: /^zitadel-tf 作業中/ })).closest("div") as HTMLElement;
  expect(await within(working).findByText("helm template を実行中")).toBeTruthy();
  const stopped = screen.getByRole("button", { name: /^br-cluster 停止中/ }).closest("div") as HTMLElement;
  expect(within(stopped).queryByText(/を実行中$/)).toBeNull();
});

test("エージェントがいれば『成果』を出し、並びは返事待ちでも変わらない", () => {
  // ツリーの順は br-cluster、zitadel-tf。zitadel-tf だけを返事待ちにする
  const task: TaskView = {
    ...sampleTeamTask,
    agents: sampleTeamTask.agents.map((a) =>
      a.role === "agent" ? { ...a, status: a.name === "zitadel-tf" ? "waiting" : "idle" } : a,
    ),
  };
  renderWithApi(<AgentsPanel task={task} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  expect(cards().map((b) => b.textContent?.trim().split(" ")[0])).toEqual(["zitadel-tf", "br-cluster"]);
  const outcomes = screen.getByRole("heading", { name: "成果" }).parentElement as HTMLElement;
  const rows = within(outcomes).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText("br-cluster")).toBeTruthy();
  expect(within(rows[1]).getByText("zitadel-tf")).toBeTruthy();
});

test("エージェントがいなければ『成果』の見出しも出さない", () => {
  renderWithApi(<AgentsPanel task={sampleOrchestratedTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  expect(screen.queryByRole("heading", { name: "成果" })).toBeNull();
});

test.each([
  ["指揮の枚が無いとき", sampleTeamTask, sampleOrchestrator.id, 2],
  ["指揮の枚があるとき", waitingOrchestratorTask, sampleTeamAgent.id, 3],
])("題名の横の人数は、指揮を除いたエージェントの数(%s)", (_, task, currentAgentId, count) => {
  renderWithApi(<AgentsPanel task={task} currentAgentId={currentAgentId} onOpen={() => {}} />);

  expect(cards()).toHaveLength(count);
  const panel = screen.getByRole("complementary", { name: "エージェント" });
  expect(within(panel).getByRole("heading", { name: "エージェント" }).nextElementSibling?.textContent).toBe("2");
});

test("エージェントの枚にブランチ名を出す", () => {
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  expect(within(screen.getByRole("button", { name: /^br-cluster 返事待ち/ })).getByText("unify-callback")).toBeTruthy();
});

test("開いている会話の枚には、許可・拒否のボタンと質問の頭を出さない", async () => {
  const permission = sampleTeamAgentTimeline.filter((i) => i.kind === "permission");
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleTeamAgent.id} onOpen={() => {}} />, {
    api: fakeApi({ timeline: async () => [...permission, sampleQuestion] }),
  });

  // ほかの枚には出る。出たあとなら、開いている会話の時系列も読み終えている
  expect(await screen.findByRole("button", { name: "zitadel-tf を許可" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "zitadel-tf を拒否" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "br-cluster を許可" })).toBeNull();
  expect(screen.queryByRole("button", { name: "br-cluster を拒否" })).toBeNull();
  expect(screen.getAllByText("push したあと PR を作りますか？")).toHaveLength(1);
});

test("エージェントがいなければ「まだいません。指揮に頼むと増えます。」と出す", () => {
  renderWithApi(<AgentsPanel task={sampleOrchestratedTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />);

  expect(screen.getByText("まだいません。指揮に頼むと増えます。")).toBeTruthy();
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
      <AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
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
      <AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={() => {}} />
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

test("質問待ちの枚は、質問の頭を出し、質問を押すと会話へ移る", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  renderWithApi(<AgentsPanel task={sampleTeamTask} currentAgentId={sampleOrchestrator.id} onOpen={onOpen} />, {
    api: fakeApi({ timeline: async (id) => (id === sampleTeamAgent.id ? [sampleQuestion] : []) }),
  });

  const question = await screen.findByText("push したあと PR を作りますか？");
  expect(screen.queryByRole("button", { name: /を許可|を拒否|会話へ/ })).toBeNull();
  await user.click(question);
  expect(onOpen).toHaveBeenCalledWith(sampleTeamAgent);
});
