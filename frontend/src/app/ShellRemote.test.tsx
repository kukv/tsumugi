import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteView, type RemoteWorkspaceView, type WorkspaceView } from "../api/client";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import {
  sampleActiveRemote,
  sampleAgent,
  sampleLead,
  sampleRemoteTimeline,
  sampleSettings,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../testing/samples";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { Shell } from "./Shell";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

type Peer = RemoteView["peers"][number];
const peer: Peer = { ...sampleActiveRemote.peers[0], name: "WIN-PC", canReadTimeline: true };

// ID は手元のタスクとエージェントと同じにする
const remoteList: RemoteWorkspaceView[] = [
  {
    title: "仕事用",
    tasks: [
      {
        id: sampleTeamTask.id,
        title: "相手の集計",
        agents: [
          { id: sampleLead.id, role: "lead", status: "idle", closed: false, name: "lead", title: "lead" },
          { id: sampleTeamAgent.id, role: "agent", status: "idle", closed: false, name: "shop-api", title: "API" },
          { id: "closed-1", role: "agent", status: "stopped", closed: true, name: "old", title: "old" },
        ],
      },
      { id: "empty", title: "誰もいないタスク", agents: [] },
    ],
  },
];

const sidebar = () => screen.getByRole("navigation", { name: "ワークスペースとタスク" });
const row = (name: string | RegExp) => within(sidebar()).findByRole("button", { name });
const remoteRow = () => row(/^相手の集計/);
const current = () => [...document.querySelectorAll('[aria-current="true"]')].map((e) => e.textContent ?? "");
const footer = () => screen.findByText("WIN-PC の会話です。表示だけできます");
const noFooter = () => expect(screen.queryByText("WIN-PC の会話です。表示だけできます")).toBeNull();
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const composer = (agent: string) => screen.findByRole("textbox", { name: `あなたとして ${agent} に送信` });

async function start(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  let peers = [peer];
  let remote = true;
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((l) => l(e)));
  const remoteTimeline = vi.fn<Api["remoteTimeline"]>(async () => ({ omitted: 0, items: sampleRemoteTimeline }));
  const remoteTasks = vi.fn<Api["remoteTasks"]>(async () => remoteList);
  const setViewing = vi.fn<Api["setViewing"]>(async () => {});
  const api = fakeApi({
    settings: async () => ({ ...sampleSettings, remote }),
    remoteStatus: async () => ({ ...sampleActiveRemote, peers }),
    remoteTimeline,
    remoteTasks,
    setViewing,
    ...overrides,
  });
  const result = renderWithApi(<Shell />, { api, events });
  await composer("warden-tf");
  await remoteRow();
  const setPeers = (next: Peer[]) => {
    peers = next;
    emit({ type: "remote" });
  };
  const turnOff = () => {
    remote = false;
    return act(() => result.queryClient.invalidateQueries({ queryKey: ["settings"] }));
  };
  // 相手の会話を開いて、中身が出るのを待つ
  const openRemote = async () => {
    await user.click(await remoteRow());
    await footer();
  };
  return { ...result, user, emit, setPeers, turnOff, openRemote, remoteTimeline, remoteTasks, setViewing };
}

test("相手のタスクの行を押すとリードの会話が開き、エージェントの行で切り替わる", async () => {
  const { user, openRemote, remoteTimeline } = await start();
  await openRemote();

  expect(await heading("相手の集計")).toBeTruthy();
  expect(remoteTimeline.mock.calls).toEqual([[peer.id, sampleLead.id]]);
  expect(within(sidebar()).queryByRole("button", { name: /^lead/ })).toBeNull();
  expect(within(sidebar()).getByRole("button", { name: /クローズ済み 1/ })).toBeTruthy();

  await user.click(await row(/^API shop-api/));

  await waitFor(() => expect(remoteTimeline).toHaveBeenLastCalledWith(peer.id, sampleTeamAgent.id));
  expect(current()).toHaveLength(1);
  expect(current()[0]).toContain("shop-api");
  expect((await remoteRow()).getAttribute("aria-current")).toBeNull();
});

test("開いている間は、右の欄とそのボタン、タスクのメニュー、入力欄が無い", async () => {
  const { openRemote } = await start();
  await openRemote();

  expect(screen.queryByRole("complementary", { name: "タスクの様子" })).toBeNull();
  expect(screen.queryByRole("button", { name: "右のパネル" })).toBeNull();
  expect(screen.queryByRole("button", { name: "タスクのメニュー" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("エージェントのいない相手のタスクは、手元と同じ文を出して取りに行かない", async () => {
  const { user, remoteTimeline } = await start();
  await user.click(await row(/^誰もいないタスク/));

  expect(await screen.findByText("このタスクにはエージェントがいません")).toBeTruthy();
  expect(current()).toHaveLength(1);
  expect(remoteTimeline).not.toHaveBeenCalled();
});

test("選んだ印は、ID が同じでも、手元と相手のどちらかの 1 つだけ", async () => {
  const other = { ...peer, id: "peer-2", name: "MAC-PC" };
  const { user, setPeers } = await start();
  setPeers([peer, other]);
  await waitFor(() => expect(within(sidebar()).getAllByRole("button", { name: /^相手の集計/ })).toHaveLength(2));
  await user.click(await row(/^コールバックを揃える (?!の)/));
  expect(current()).toHaveLength(1);

  await user.click(within(sidebar()).getAllByRole("button", { name: /^相手の集計/ })[1]);

  expect(current()).toHaveLength(1);
  expect(current()[0]).toContain("相手の集計");
  expect(screen.getByRole("list", { name: "相手の PC: MAC-PC" }).querySelector('[aria-current="true"]')).toBeTruthy();
  // 手元の同じ ID のタスクの下の行も、畳んだまま
  expect(within(sidebar()).queryByRole("button", { name: "aurora 対応待ち" })).toBeNull();
});

type Context = Awaited<ReturnType<typeof start>>;

test.each<[string, (c: Context) => Promise<void>, string]>([
  ["手元のタスクを選ぶ", async ({ user }) => user.click(await row(/^add-renovate (?!の)/)), "add-renovate"],
  ["⌘1", async ({ user }) => user.keyboard("{Meta>}1{/Meta}"), "fix-warden-login"],
  ["⌘2", async ({ user }) => user.keyboard("{Meta>}2{/Meta}"), "feat/login"],
  [
    "ワークスペースのメニュー",
    async ({ user }) => {
      await user.click(screen.getByRole("button", { name: "ワークスペース home-lab" }));
      await user.click(screen.getByRole("button", { name: /^task-mgmt/ }));
    },
    "feat/login",
  ],
  [
    "対応待ちのメニュー",
    async ({ user }) => {
      await user.click(screen.getByRole("button", { name: "対応待ち 2 件" }));
      await user.click(screen.getByRole("button", { name: "aurora home-lab / コールバックを揃える" }));
    },
    "コールバックを揃える",
  ],
  [
    "通知から開く",
    async ({ emit }) => {
      emit({ type: "open", taskId: sampleTeamTask.id, agentId: sampleTeamAgent.id, requestId: "req_01" });
    },
    "コールバックを揃える",
  ],
  [
    "手元のタスクの名前を変え始める",
    async ({ user }) => {
      await user.click(screen.getByRole("button", { name: "fix-warden-login のメニュー" }));
      await user.click(screen.getByRole("button", { name: "名前を変更" }));
      await screen.findByRole("textbox", { name: "タスク名" });
    },
    "",
  ],
])("%s と、手元の会話に戻る", async (_, leave, title) => {
  const context = await start();
  await context.openRemote();

  await leave(context);

  await waitFor(noFooter);
  if (title) expect(await heading(title)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "相手の集計" })).toBeNull();
});

test("タスクを作ると、手元の会話に戻る", async () => {
  const created = { ...sampleTask, id: "created", name: "new-task", title: "new-task" };
  let tree = sampleTree;
  const { user, openRemote } = await start({
    tree: async () => tree,
    createTask: async () => {
      tree = [{ ...sampleTree[0], tasks: [...sampleTree[0].tasks, created] }, sampleTree[1]];
      return created;
    },
  });
  await openRemote();

  await user.click(screen.getByRole("button", { name: "新しいタスク" }));
  const dialog = await screen.findByRole("dialog", { name: "home-lab に新しいタスク" });
  await user.type(within(dialog).getByRole("textbox", { name: "タスク名" }), "new-task");
  await user.type(within(dialog).getByRole("textbox", { name: "リポジトリ" }), "tsumugi{Enter}");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  expect(await heading("new-task")).toBeTruthy();
  noFooter();
});

test("ワークスペースを作ると、手元の表示に戻る", async () => {
  let tree: WorkspaceView[] = sampleTree;
  const { user, openRemote } = await start({
    tree: async () => tree,
    createWorkspace: async (name) => {
      tree = [...tree, { ...sampleTree[1], name, title: name, tasks: [] }];
    },
  });
  await openRemote();

  await user.click(screen.getByRole("button", { name: "ワークスペース home-lab" }));
  await user.click(screen.getByRole("button", { name: "新しいワークスペース" }));
  const dialog = await screen.findByRole("dialog", { name: "新しいワークスペース" });
  await user.type(within(dialog).getByRole("textbox", { name: "名前" }), "created");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  expect(await screen.findByText("created で何を進めますか?")).toBeTruthy();
  noFooter();
});

test("書きかけの文は、相手の会話を開いて戻っても残る", async () => {
  const { user, openRemote } = await start();
  await waitFor(async () => expect(document.activeElement).toBe(await composer("warden-tf")));
  await user.keyboard("ログインの件");
  await openRemote();

  await user.click(await row(/^fix-warden-login (?!の)/));

  expect(await composer("warden-tf")).toHaveProperty("value", "ログインの件");
});

test("開いている間は手元の会話を見ていないと伝え、終わった手元のタスクは完了のまま残る", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const teamTree = (status: "working" | "idle"): WorkspaceView[] => [
    {
      ...sampleTree[0],
      tasks: [sampleTask, { ...sampleTeamTask, agents: sampleTeamTask.agents.map((a) => ({ ...a, status })) }],
    },
  ];
  let tree = teamTree("working");
  const { user, openRemote, setViewing, queryClient } = await start({ tree: async () => tree });
  await user.click(await row("コールバックを揃える 作業中"));
  await openRemote();
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(""));

  tree = teamTree("idle");
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  expect(await row("コールバックを揃える 完了")).toBeTruthy();

  await user.click(await row(/^fix-warden-login (?!の)/));
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(sampleAgent.id));
  expect(await row("コールバックを揃える 完了")).toBeTruthy();
});

test.each<[string, (c: Context) => unknown]>([
  ["切れる", ({ setPeers }) => setPeers([{ ...peer, connected: false }])],
  ["取り消す", ({ setPeers }) => setPeers([])],
  ["設定をオフにする", ({ turnOff }) => turnOff()],
])("%s と、切れた文を出し、「手元のタスクに戻る」で戻れる", async (_, cut) => {
  const context = await start();
  await context.openRemote();

  await cut(context);

  expect(await screen.findByText("WIN-PC との接続が切れました")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.queryByRole("heading", { name: "相手の集計" })).toBeNull();
  await context.user.click(screen.getByRole("button", { name: "手元のタスクに戻る" }));
  expect(await composer("warden-tf")).toBeTruthy();
});

test.each([
  ["サイドバーを開いたまま", false],
  ["サイドバーを閉じていて", true],
])("%sつなぎ直ると、一覧から取り直して同じ会話を出す", async (_, hidden) => {
  const { user, openRemote, setPeers, remoteTasks, remoteTimeline } = await start();
  await openRemote();
  if (hidden) await user.click(screen.getByRole("button", { name: "サイドバー" }));
  setPeers([{ ...peer, connected: false }]);
  await screen.findByText("WIN-PC との接続が切れました");
  let answer: (list: RemoteWorkspaceView[]) => void = () => {};
  remoteTasks.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

  setPeers([peer]);

  expect((await within(screen.getByRole("main")).findAllByRole("progressbar")).length).toBeGreaterThan(0);
  expect(screen.queryByText("相手の PC にこのタスクはありません")).toBeNull();
  noFooter();
  await act(async () => answer(remoteList));
  await footer();
  expect(remoteTimeline).toHaveBeenCalledTimes(2);
  expect(remoteTimeline).toHaveBeenLastCalledWith(peer.id, sampleLead.id);
});

test("一覧を取れなければ失敗と再試行を出し、取れたあとに無いタスクは、無いと出す", async () => {
  const { user, openRemote, setPeers, remoteTasks } = await start();
  await openRemote();
  setPeers([{ ...peer, connected: false }]);
  await screen.findByText("WIN-PC との接続が切れました");
  remoteTasks.mockRejectedValue(new ApiError("conflict", "相手から返事がありません"));
  setPeers([peer]);

  const main = within(screen.getByRole("main"));
  expect((await main.findByRole("alert")).textContent).toContain("相手から返事がありません");
  remoteTasks.mockResolvedValue([]);
  await user.click(main.getByRole("button", { name: "再試行" }));

  expect(await screen.findByText("相手の PC にこのタスクはありません")).toBeTruthy();
});

test("名前を渡さない版の一覧では、エージェントの行を出さない", async () => {
  const nameless = remoteList.map((w) => ({
    ...w,
    tasks: w.tasks.map((t) => ({ ...t, agents: t.agents.map((a) => ({ ...a, name: "", title: "" })) })),
  }));
  const { user } = await start({ remoteTasks: async () => nameless });
  await user.click(await remoteRow());
  await footer();

  const list = within(screen.getByRole("list", { name: "相手の PC: WIN-PC" }));
  expect(list.getAllByRole("button")).toHaveLength(2);
  expect(list.queryByText(/クローズ済み/)).toBeNull();
});

test("相手の会話を開いていることは、localStorage に書かない", async () => {
  const { openRemote } = await start();
  const before = JSON.stringify({ ...localStorage });
  await openRemote();

  expect(JSON.stringify({ ...localStorage })).toBe(before);
});
