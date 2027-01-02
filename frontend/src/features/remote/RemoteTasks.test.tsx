import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { type Api, ApiError, type RemoteAgentView, type RemoteView, type RemoteWorkspaceView } from "../../api/client";
import type { AgentEvent, ConnectAgentEvents } from "../../app/agentEvents";
import { useAgentEvents } from "../../app/useAgentEvents";
import { advance } from "../../testing/advance";
import { fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleRemote } from "../../testing/samples";
import type { RemoteTarget } from "./OpenedRemote";
import { RemoteTasks } from "./RemoteTasks";

afterEach(() => vi.useRealTimers());

type Peer = RemoteView["peers"][number];
const peer: Peer = {
  id: "peer-1",
  name: "WIN-PC",
  number: "",
  address: null,
  connected: true,
  problem: null,
  canListTasks: true,
  canReadTimeline: false,
  canSend: false,
  acceptsSend: false,
};

const agent = (status: RemoteAgentView["status"], extra: Partial<RemoteAgentView> = {}): RemoteAgentView => ({
  id: `agent-${status}`,
  role: "agent",
  status,
  closed: false,
  name: "",
  title: "",
  ...extra,
});

const workspaces = (...tasks: [title: string, ...statuses: RemoteAgentView["status"][]][]): RemoteWorkspaceView[] => [
  {
    title: "仕事用",
    tasks: tasks.map(([title, ...statuses]) => ({ id: title, title, agents: statuses.map((s) => agent(s)) })),
  },
];

// Shell と同じく、bun のイベントを受けながら描く
function Screen({ selected = null }: { selected?: RemoteTarget | null }) {
  useAgentEvents(() => {});
  return (
    <ul>
      <RemoteTasks selected={selected} onOpen={() => {}} />
    </ul>
  );
}

function setup(overrides: Partial<Api> = {}, initial: Peer[] = [peer], selected: RemoteTarget | null = null) {
  let peers = initial;
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((l) => l(e)));
  const remoteStatus = vi.fn(async () => ({ ...sampleRemote, peers }));
  const result = renderWithApi(<Screen selected={selected} />, {
    api: fakeApi({ remoteStatus, ...overrides }),
    events,
  });
  const setPeers = (next: Peer[]) => {
    peers = next;
    emit({ type: "remote" });
  };
  return { ...result, emit, setPeers, remoteStatus };
}

// タスクの行の、目に見える文字と読み上げの文字
const rows = () =>
  within(screen.getByRole("list", { name: "相手の PC: WIN-PC" }))
    .getAllByRole("listitem")
    .map((li) => {
      const copy = li.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return copy.textContent ?? "";
    });

// 行の右端に目に見える文字(読み上げだけのものを除く)
const visibleNote = (title: string) => {
  const note = screen.getByText(title).closest("button")?.querySelector(":scope > span:last-child")?.cloneNode(true);
  const copy = note as HTMLElement;
  copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
  return copy.textContent ?? "";
};

test("相手ごとの見出しの下に、ワークスペースとタスクの順のまま、行を並べる", async () => {
  const list: RemoteWorkspaceView[] = [
    ...workspaces(["在庫の集計", "waiting"], ["長い名前", "working"]),
    { title: "個人", tasks: [{ id: "t3", title: "README の更新", agents: [agent("idle")] }] },
  ];
  setup({ remoteTasks: async () => list });
  expect(await screen.findByRole("heading", { name: "相手の PC: WIN-PC" })).toBeTruthy();
  await screen.findByText("在庫の集計");
  expect(rows()).toEqual([
    "在庫の集計 仕事用 相手の PC で対応待ち",
    "長い名前 仕事用 作業中",
    "README の更新 個人 待機中",
  ]);
  // 長い名前は、切っても全体を確かめられる
  expect(screen.getByText("長い名前").getAttribute("title")).toBe("長い名前");
  expect(screen.getByText("個人").getAttribute("title")).toBe("個人");
  expect(screen.getByRole("heading").getAttribute("title")).toBe("相手の PC: WIN-PC");
});

test("行はボタンで、メニューは付けない", async () => {
  setup({ remoteTasks: async () => workspaces(["在庫の集計", "waiting"]) });
  await screen.findByText("在庫の集計");
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    expect.stringContaining("在庫の集計") as unknown as string,
  ]);
  expect(screen.queryByRole("link")).toBeNull();
});

test.each<[string, RemoteAgentView["status"][], string, string, string]>([
  [
    "対応待ちは、ほかが動いていても優先する",
    ["working", "waiting", "unknown"],
    "waiting",
    "相手の PC で対応待ち",
    "対応待ち",
  ],
  ["動いていれば作業中", ["idle", "starting", "unknown"], "working", "作業中", ""],
  ["知らない状態があり、ほかに優先する状態が無ければ状態不明", ["idle", "unknown"], "unknown", "状態不明", "状態不明"],
  ["停止だけなら、手元の行と同じく待機中", ["stopped"], "idle", "待機中", ""],
])("行の状態: %s", async (_, statuses, glyph, spoken, visible) => {
  setup({ remoteTasks: async () => workspaces(["在庫の集計", ...statuses]) });
  await screen.findByText("在庫の集計");
  expect(rows()).toEqual([`在庫の集計 仕事用 ${spoken}`]);
  expect(
    screen.getByText("在庫の集計").closest("li")?.querySelector("[data-status]")?.getAttribute("data-status"),
  ).toBe(glyph);
  expect(visibleNote("在庫の集計")).toBe(visible);
});

test("対応待ちの説明は「相手の PC で対応待ち」", async () => {
  setup({ remoteTasks: async () => workspaces(["在庫の集計", "waiting"]) });
  await screen.findByText("在庫の集計");
  expect(screen.getByTitle("相手の PC で対応待ち")).toBeTruthy();
});

test("同じ ID が重なった一覧が替わっても、古い行は残らない", async () => {
  const remoteTasks = vi
    .fn<Api["remoteTasks"]>()
    .mockResolvedValueOnce(workspaces(["重複", "idle"], ["重複", "idle"], ["重複", "idle"]))
    .mockResolvedValue(workspaces(["今の内容", "idle"]));
  const { emit } = setup({ remoteTasks });
  await screen.findAllByText("重複");
  emit({ type: "remoteTasks", peerId: peer.id });
  await screen.findByText("今の内容");
  expect(rows()).toEqual(["今の内容 仕事用 待機中"]);
});

test("相手がいなければ、見出しも出さず、問い合わせない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const remoteTasks = vi.fn(async () => workspaces());
  const { container, remoteStatus } = setup({ remoteTasks }, []);
  await waitFor(() => expect(remoteStatus).toHaveBeenCalled());
  await advance(20);
  expect(container.querySelector("ul")?.childElementCount).toBe(0);
  expect(remoteTasks).not.toHaveBeenCalled();
});

test("読み込み中はスピナーを出す", async () => {
  setup({ remoteTasks: pending });
  expect(await screen.findByRole("progressbar", { name: "読み込み中" })).toBeTruthy();
});

test("タスクが無ければ「まだありません」", async () => {
  setup({ remoteTasks: async () => workspaces() });
  expect(await screen.findByText("まだありません")).toBeTruthy();
});

test("一覧を頼めない版の相手には、問い合わせずに、使えないことを出す", async () => {
  const remoteTasks = vi.fn(async () => workspaces());
  setup({ remoteTasks }, [{ ...peer, canListTasks: false }]);
  expect(await screen.findByText("相手の tsumugi では使えません")).toBeTruthy();
  expect(screen.queryByText("まだありません")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(remoteTasks).not.toHaveBeenCalled();
});

test("取れなければ、その理由を出す", async () => {
  setup({ remoteTasks: () => Promise.reject(new ApiError("conflict", "相手から返事がありません")) });
  expect((await screen.findByRole("alert")).textContent).toBe("相手から返事がありません");
  expect(screen.queryByText("まだありません")).toBeNull();
});

test("取り直しに失敗しても、前の一覧を残して、理由も出す", async () => {
  const remoteTasks = vi
    .fn<Api["remoteTasks"]>()
    .mockResolvedValueOnce(workspaces(["在庫の集計", "idle"]))
    .mockRejectedValue(new ApiError("conflict", "相手から返事がありません"));
  const { emit } = setup({ remoteTasks });
  await screen.findByText("在庫の集計");
  emit({ type: "remoteTasks", peerId: peer.id });
  expect((await screen.findByRole("alert")).textContent).toBe("相手から返事がありません");
  expect(screen.getByText("在庫の集計")).toBeTruthy();
});

// 呼ぶたびに止まる remoteTasks。answer で古い順に返す
function held() {
  const waiting: ((list: RemoteWorkspaceView[]) => void)[] = [];
  const remoteTasks = vi.fn(
    (_peerId: string) => new Promise<RemoteWorkspaceView[]>((resolve) => waiting.push(resolve)),
  );
  const answer = (list: RemoteWorkspaceView[]) => act(async () => waiting.shift()?.(list));
  return { remoteTasks, answer };
}

test("取り直しの途中に変わったら、何回でも、終わったあとの 1 回にまとめる", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { remoteTasks, answer } = held();
  const { emit } = setup({ remoteTasks });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(1));

  for (let i = 0; i < 5; i++) emit({ type: "remoteTasks", peerId: peer.id });
  await advance(50);
  expect(remoteTasks).toHaveBeenCalledTimes(1);

  // 進行中の取り直しは捨てないので、その結果が出る
  await answer(workspaces(["古い内容", "idle"]));
  expect(await screen.findByText("古い内容")).toBeTruthy();
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(2));

  await answer(workspaces(["新しい内容", "idle"]));
  expect(await screen.findByText("新しい内容")).toBeTruthy();
  await advance(50);
  expect(remoteTasks).toHaveBeenCalledTimes(2);

  // 落ち着いたあとの変化は、すぐに取り直す
  emit({ type: "remoteTasks", peerId: peer.id });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(3));
});

test("ほかの相手の変化では取り直さない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const remoteTasks = vi.fn(async () => workspaces(["在庫の集計", "idle"]));
  const { emit } = setup({ remoteTasks });
  await screen.findByText("在庫の集計");
  emit({ type: "remoteTasks", peerId: "peer-2" });
  await advance(50);
  expect(remoteTasks).toHaveBeenCalledTimes(1);
});

test("相手がいなくなったら一覧を捨て、戻ったら取り直す", async () => {
  const { remoteTasks, answer } = held();
  const { setPeers, queryClient } = setup({ remoteTasks });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(1));
  await answer(workspaces(["前の内容", "idle"]));
  await screen.findByText("前の内容");

  setPeers([]);
  await waitFor(() => expect(screen.queryByText("前の内容")).toBeNull());
  await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ["remote-tasks"] })).toEqual([]));

  setPeers([peer]);
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("前の内容")).toBeNull();
  await answer(workspaces(["今の内容", "idle"]));
  expect(await screen.findByText("今の内容")).toBeTruthy();
});

test("切れている相手は見出しも出さず、一覧を頼まず、前の一覧も残さない", async () => {
  const offline: Peer = { ...peer, connected: false, canListTasks: false };
  const { remoteTasks, answer } = held();
  const { setPeers, queryClient, remoteStatus } = setup({ remoteTasks }, [offline]);
  await waitFor(() => expect(remoteStatus).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByRole("heading")).toBeNull();
  expect(remoteTasks).not.toHaveBeenCalled();

  setPeers([peer]);
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(1));
  await answer(workspaces(["前の内容", "idle"]));
  await screen.findByText("前の内容");

  setPeers([offline]);
  await waitFor(() => expect(screen.queryByRole("heading")).toBeNull());
  await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ["remote-tasks"] })).toEqual([]));

  setPeers([peer]);
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("前の内容")).toBeNull();
});

test("相手が 2 台なら、それぞれの一覧を出す", async () => {
  const two = [peer, { ...sampleActiveRemote.peers[0], id: "peer-2", name: "MAC-PC" }];
  const { setPeers } = setup({
    remoteTasks: async (id) => workspaces([id === peer.id ? "在庫の集計" : "README の更新", "idle"]),
  });
  setPeers(two);
  expect(await screen.findByText("README の更新")).toBeTruthy();
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["相手の PC: WIN-PC", "相手の PC: MAC-PC"]);
});

test("失敗したら「再試行」で取り直せる", async () => {
  const user = userEvent.setup();
  const remoteTasks = vi
    .fn<Api["remoteTasks"]>()
    .mockRejectedValueOnce(new ApiError("conflict", "相手から返事がありません"))
    .mockResolvedValue(workspaces(["在庫の集計", "idle"]));
  setup({ remoteTasks });
  await user.click(await screen.findByRole("button", { name: "再試行" }));
  expect(await screen.findByText("在庫の集計")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
});

test("前の一覧が残る失敗でも「再試行」を出し、取り直し中は押せない", async () => {
  const user = userEvent.setup();
  const remoteTasks = vi
    .fn<Api["remoteTasks"]>()
    .mockResolvedValueOnce(workspaces(["在庫の集計", "idle"]))
    .mockRejectedValueOnce(new ApiError("conflict", "相手から返事がありません"))
    .mockImplementation(pending);
  const { emit } = setup({ remoteTasks });
  await screen.findByText("在庫の集計");
  emit({ type: "remoteTasks", peerId: peer.id });

  const retry = await screen.findByRole<HTMLButtonElement>("button", { name: "再試行" });
  await user.click(retry);
  await waitFor(() => expect(retry.disabled).toBe(true));
  expect(remoteTasks).toHaveBeenCalledTimes(3);
  expect(screen.getByText("在庫の集計")).toBeTruthy();
});

test("一覧が出たあとの取り直し中の変化も、終わったあとの 1 回にまとめる", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { remoteTasks, answer } = held();
  const { emit } = setup({ remoteTasks });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(1));
  await answer(workspaces(["最初の内容", "idle"]));
  await screen.findByText("最初の内容");

  emit({ type: "remoteTasks", peerId: peer.id });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(2));
  for (let i = 0; i < 5; i++) emit({ type: "remoteTasks", peerId: peer.id });
  await advance(50);
  expect(remoteTasks).toHaveBeenCalledTimes(2);

  await answer(workspaces(["途中の内容", "idle"]));
  expect(await screen.findByText("途中の内容")).toBeTruthy();
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(3));
  await answer(workspaces(["新しい内容", "idle"]));
  expect(await screen.findByText("新しい内容")).toBeTruthy();
  await advance(50);
  expect(remoteTasks).toHaveBeenCalledTimes(3);
});

test("ある相手の取り直し中でも、ほかの相手の取り直しは待たせない", async () => {
  const { remoteTasks, answer } = held();
  const { emit } = setup({ remoteTasks }, [peer, { ...peer, id: "peer-2", name: "MAC-PC" }]);
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(2));
  // 2 台とも最初の取得を返してから、1 台目だけを取り直しの途中にする
  await answer(workspaces());
  await answer(workspaces());

  emit({ type: "remoteTasks", peerId: peer.id });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(3));
  emit({ type: "remoteTasks", peerId: peer.id });
  emit({ type: "remoteTasks", peerId: "peer-2" });
  await waitFor(() => expect(remoteTasks).toHaveBeenCalledTimes(4));
  expect(remoteTasks.mock.calls[3]).toEqual(["peer-2"]);
});

// リードと、開いているエージェントと、クローズ済みのエージェントのいるタスク
const member = (id: string, extra: Partial<RemoteAgentView> = {}) =>
  agent("idle", { id, name: id, title: id, ...extra });
const team = (id: string, ...added: RemoteAgentView[]) => ({
  id,
  title: id,
  agents: [member("lead", { role: "lead" }), ...added, member("api"), member("old", { closed: true })],
});
const listOf = (...tasks: RemoteWorkspaceView["tasks"]): RemoteWorkspaceView[] => [{ title: "仕事用", tasks }];
const target = (taskId: string): RemoteTarget => ({ peerId: peer.id, peerName: peer.name, taskId, agentId: "lead" });
const current = () => [...document.querySelectorAll('[aria-current="true"]')];

test.each([
  ["タスクの行", /^team /, listOf(team("new"), team("team"))],
  ["エージェントの行", /^api /, listOf(team("team", member("web")))],
])("一覧の上に行が増えても、フォーカスと開いた欄は同じ%sに残る", async (_, name, next) => {
  const user = userEvent.setup();
  const remoteTasks = vi.fn<Api["remoteTasks"]>(async () => listOf(team("team")));
  const { emit } = setup({ remoteTasks }, [peer], target("team"));
  await user.click(await screen.findByRole("button", { name: /クローズ済み 1/ }));
  const focused = screen.getByRole("button", { name });
  act(() => focused.focus());

  remoteTasks.mockImplementation(async () => next);
  emit({ type: "remoteTasks", peerId: peer.id });
  await waitFor(() => expect(screen.getByRole("list", { name: "相手の PC: WIN-PC" }).textContent).toMatch(/new|web/));

  expect(document.activeElement).toBe(focused);
  expect(focused.textContent).toMatch(name);
  expect(screen.getByRole("button", { name: /クローズ済み 1/ }).getAttribute("aria-expanded")).toBe("true");
});

test("同じ ID のタスクとエージェントが並んでも、全部の行を出し、選んだ印は 1 つだけ", async () => {
  const errors = vi.spyOn(console, "error");
  onTestFinished(() => errors.mockRestore());
  const user = userEvent.setup();
  const twice = team("team", member("api"), member("old", { closed: true }));
  setup({ remoteTasks: async () => listOf(twice, structuredClone(twice)) }, [peer], target("team"));

  await user.click(await screen.findByRole("button", { name: /クローズ済み 2/ }));

  expect(screen.getAllByRole("button", { name: /^team / })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /^api / })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /^old / })).toHaveLength(2);
  expect(current()).toHaveLength(1);
  expect(errors).not.toHaveBeenCalled();
});

test("表示名が名前と同じエージェントの行は、名前を添えない", async () => {
  setup({ remoteTasks: async () => listOf(team("team")) }, [peer], target("team"));
  const button = await screen.findByRole("button", { name: /^api / });
  expect(button.textContent).toBe("api 待機中");
  expect(button.getAttribute("title")).toBe("api");
});
