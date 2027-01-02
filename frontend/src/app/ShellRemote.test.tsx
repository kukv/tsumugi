import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteView, type RemoteWorkspaceView, type WorkspaceView } from "../api/client";
import { advance } from "../testing/advance";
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
import { stubScroll } from "../testing/stubScroll";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { Shell } from "./Shell";

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());
afterEach(() => vi.restoreAllMocks());

type Peer = RemoteView["peers"][number];
const peer: Peer = { ...sampleActiveRemote.peers[0], name: "WIN-PC", canReadTimeline: true, canSend: true };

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
const remoteComposer = { name: /^WIN-PC の .+ に送信$/ };
const footer = () => screen.findByRole("textbox", remoteComposer);
const noFooter = () => expect(screen.queryByRole("textbox", remoteComposer)).toBeNull();
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const composer = (agent: string) => screen.findByRole("textbox", { name: `あなたとして ${agent} に送信` });

async function start(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  // 通知から開くと確認まで送るが、jsdom には無い
  stubScroll();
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

  const agent = await row(/^API/);
  expect(agent.getAttribute("title")).toBe("API（shop-api）");
  await user.click(agent);

  await waitFor(() => expect(remoteTimeline).toHaveBeenLastCalledWith(peer.id, sampleTeamAgent.id));
  expect(current()).toHaveLength(1);
  expect(current()[0]).toContain("API");
  expect((await remoteRow()).getAttribute("aria-current")).toBeNull();
});

test("検索で相手の PC のタスクを選ぶと、リードの会話が開く", async () => {
  const { user, remoteTimeline } = await start();
  await user.keyboard("{Meta>}o{/Meta}");
  await user.type(await screen.findByRole("combobox", { name: "検索" }), "相手の集計");
  await user.click(await screen.findByRole("option", { name: /^相手の集計/ }));

  expect(await heading("相手の集計")).toBeTruthy();
  expect(remoteTimeline).toHaveBeenLastCalledWith(peer.id, sampleLead.id);
});

test("開いている間は、右の欄とそのボタン、タスクのメニュー、手元の入力欄が無い", async () => {
  const { openRemote } = await start();
  await openRemote();

  expect(screen.queryByRole("complementary", { name: "タスクの様子" })).toBeNull();
  expect(screen.queryByRole("button", { name: "右のパネル" })).toBeNull();
  expect(screen.queryByRole("button", { name: "タスクのメニュー" })).toBeNull();
  expect(within(screen.getByRole("main")).getAllByRole("textbox")).toHaveLength(1);
  expect(screen.queryByRole("textbox", { name: /^あなたとして/ })).toBeNull();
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
  // 手元の同じ ID のタスクは選んでいない扱いで、動いていないエージェントは並べない
  expect(within(sidebar()).queryByRole("button", { name: "warden-tf 待機中" })).toBeNull();
});

type Context = Awaited<ReturnType<typeof start>>;

test.each<[string, (c: Context) => Promise<void>, string]>([
  ["手元のタスクを選ぶ", async ({ user }) => user.click(await row(/^add-renovate (?!の)/)), "add-renovate"],
  ["⌘1", async ({ user }) => user.keyboard("{Meta>}1{/Meta}"), "fix-warden-login"],
  ["⌘2", async ({ user }) => user.keyboard("{Meta>}2{/Meta}"), "feat/login"],
  [
    "ワークスペースのメニュー",
    async ({ user }) => {
      await user.click(screen.getByRole("button", { name: "サイドバー" }));
      await user.click(screen.getByRole("button", { name: "ワークスペース home-lab" }));
      await user.click(screen.getByRole("button", { name: /^task-mgmt/ }));
    },
    "feat/login",
  ],
  ["一覧のワークスペースの名前", async ({ user }) => user.click(await row("task-mgmt")), "feat/login"],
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
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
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
  expect(screen.queryByText("相手の PC にこのタスクかエージェントはありません")).toBeNull();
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

  expect(await screen.findByText("相手の PC にこのタスクかエージェントはありません")).toBeTruthy();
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

// 手元の 2 つのタスク。コールバックを揃える(A)のエージェントの状態を変える
const teamTree = (status: "working" | "idle"): WorkspaceView[] => [
  {
    ...sampleTree[0],
    tasks: [sampleTask, { ...sampleTeamTask, agents: sampleTeamTask.agents.map((a) => ({ ...a, status })) }],
  },
];

test("通知で別のタスクへ移っても、相手の会話の間に付いた完了は残る", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let tree = teamTree("working");
  const { user, openRemote, setViewing, emit, queryClient } = await start({ tree: async () => tree });
  await user.click(await row("コールバックを揃える 作業中"));
  await openRemote();
  tree = teamTree("idle");
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  await row("コールバックを揃える 完了");
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(""));
  const before = setViewing.mock.calls.length;

  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_01" });

  await waitFor(noFooter);
  expect(await row("コールバックを揃える 完了")).toBeTruthy();
  expect(setViewing.mock.calls.slice(before)).toEqual([[sampleAgent.id]]);
});

// まだツリーに無いタスク
const addedAgent = { ...sampleAgent, id: "added-agent" };
const added = { ...sampleTask, id: "added", name: "added", title: "added", agents: [addedAgent] };
const withAdded: WorkspaceView[] = [{ ...sampleTree[0], tasks: [...sampleTree[0].tasks, added] }, sampleTree[1]];

test("通知の会話がまだツリーに無ければ、相手の会話を出したままにし、出てから移る", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let tree = sampleTree;
  const { openRemote, emit, queryClient } = await start({ tree: async () => tree });
  await openRemote();

  emit({ type: "open", taskId: added.id, agentId: addedAgent.id, requestId: "req_01" });
  await advance(50);
  expect(await footer()).toBeTruthy();

  tree = withAdded;
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  expect(await heading("added")).toBeTruthy();
  noFooter();
});

test("相手の会話を開くと、待っていた通知の行き先を捨てる", async () => {
  let tree = sampleTree;
  const { openRemote, emit, queryClient } = await start({ tree: async () => tree });
  emit({ type: "open", taskId: added.id, agentId: addedAgent.id, requestId: "req_01" });
  await openRemote();

  tree = withAdded;
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  await row(/^added (?!の)/);

  expect(await footer()).toBeTruthy();
});

test("「手元のタスクに戻る」を押すと、待っていた通知の行き先を捨てる", async () => {
  let tree = sampleTree;
  const { user, openRemote, emit, setPeers, queryClient } = await start({ tree: async () => tree });
  await openRemote();
  emit({ type: "open", taskId: added.id, agentId: addedAgent.id, requestId: "req_01" });
  await setPeers([]);
  await user.click(await screen.findByRole("button", { name: "手元のタスクに戻る" }));

  tree = withAdded;
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  await row(/^added (?!の)/);

  expect(await composer("warden-tf")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "added" })).toBeNull();
});

test("相手の会話を開くと、手元の名前を変える欄を捨てる", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "fix-warden-login のメニュー" }));
  await user.click(screen.getByRole("button", { name: "名前を変更" }));
  await screen.findByRole("textbox", { name: "タスク名" });

  // macOS の WebKit と同じく、押してもフォーカスが移らないので、欄は離れないまま消える
  fireEvent.click(await remoteRow());
  await footer();
  await user.click(await row(/^fix-warden-login (?!の)/));

  expect(await heading("fix-warden-login")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "タスク名" })).toBeNull();
});

test.each<[string, RemoteWorkspaceView["tasks"][number]["agents"], string]>([
  ["リード", [...remoteList[0].tasks[0].agents].reverse(), sampleLead.id],
  ["リードがいなければ先頭", remoteList[0].tasks[0].agents.slice(1), sampleTeamAgent.id],
])("エージェントのいないタスクにエージェントが増えると、会話を出す: %s", async (_, agents, expected) => {
  const { user, emit, remoteTasks, remoteTimeline } = await start();
  await user.click(await row(/^誰もいないタスク/));
  await screen.findByText("このタスクにはエージェントがいません");

  remoteTasks.mockResolvedValue([{ title: "仕事用", tasks: [{ id: "empty", title: "誰もいないタスク", agents }] }]);
  emit({ type: "remoteTasks", peerId: peer.id });

  await footer();
  expect(remoteTimeline.mock.calls).toEqual([[peer.id, expected]]);
});

test("設定をオフにしたあとは、remoteStatus も remoteTasks も呼ばない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const remoteStatus = vi.fn<Api["remoteStatus"]>(async () => ({ ...sampleActiveRemote, peers: [peer] }));
  const { openRemote, turnOff, emit, remoteTasks } = await start({ remoteStatus });
  await openRemote();
  await turnOff();
  await screen.findByText("WIN-PC との接続が切れました");
  const calls = [remoteStatus.mock.calls.length, remoteTasks.mock.calls.length];

  emit({ type: "remote" });
  emit({ type: "remoteTasks", peerId: peer.id });
  await advance(300);

  expect([remoteStatus.mock.calls.length, remoteTasks.mock.calls.length]).toEqual(calls);
});

test("設定がオフの PC では、remoteStatus も remoteTasks も 1 度も呼ばない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const remoteStatus = vi.fn<Api["remoteStatus"]>(async () => ({ ...sampleActiveRemote, peers: [peer] }));
  const remoteTasks = vi.fn<Api["remoteTasks"]>(async () => remoteList);
  renderWithApi(<Shell />, { api: fakeApi({ remoteStatus, remoteTasks }) });
  await composer("warden-tf");
  await advance(50);

  expect(remoteStatus).not.toHaveBeenCalled();
  expect(remoteTasks).not.toHaveBeenCalled();
});

// 相手の会話の ID は手元と同じ。手元の操作に届かないことを、両方向で見る
const localCalls = () => ({
  send: vi.fn<Api["send"]>(async () => {}),
  addAttachment: vi.fn<Api["addAttachment"]>(async () => new Promise(() => {})),
  commands: vi.fn<Api["commands"]>(async () => []),
  interrupt: vi.fn<Api["interrupt"]>(async () => {}),
  sendRemote: vi.fn<Api["sendRemote"]>(async () => "sent"),
});

test("相手の会話の送信、ファイルの貼り付けとドロップ、/ の入力は、手元の操作を呼ばない", async () => {
  const calls = localCalls();
  const { user, openRemote } = await start(calls);
  for (const call of Object.values(calls)) call.mockClear();
  await openRemote();
  const box = await footer();
  const file = new File(["x"], "a.png", { type: "image/png" });
  const data = { items: [], files: [file], types: ["Files"], getData: () => "" };

  fireEvent.paste(box, { clipboardData: data });
  // ドロップは画面の側で捨てるので、ファイルは開かれず、文も入らない
  expect(fireEvent.dragOver(box, { dataTransfer: data })).toBe(false);
  expect(fireEvent.drop(box, { dataTransfer: data })).toBe(false);
  expect((box as HTMLTextAreaElement).value).toBe("");
  await user.type(box, "/clear");
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByText("送信済み");

  expect(calls.sendRemote.mock.calls).toEqual([[peer.id, sampleLead.id, "/clear", expect.any(String)]]);
  expect(calls.send).not.toHaveBeenCalled();
  expect(calls.addAttachment).not.toHaveBeenCalled();
  expect(calls.commands).not.toHaveBeenCalled();
  expect(calls.interrupt).not.toHaveBeenCalled();
});

test("手元の会話の送信は、相手への送信を呼ばない。相手への書きかけは、手元と混ざらず残る", async () => {
  const calls = localCalls();
  const { user, openRemote } = await start(calls);
  await openRemote();
  await user.type(await footer(), "相手への文");
  await user.click(await row(/^コールバックを揃える (?!の)/));
  const local = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^あなたとして/ });
  expect(local.value).toBe("");
  await user.type(local, "手元の文{Enter}");

  await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
  expect(calls.sendRemote).not.toHaveBeenCalled();
  await user.click(await remoteRow());
  expect(((await footer()) as HTMLTextAreaElement).value).toBe("相手への文");
});

test("相手が返事待ちの間に送っても、対応待ちのカードとサイドバーの印が残り、押せるものは無い", async () => {
  const waiting = remoteList.map((w) => ({
    ...w,
    tasks: w.tasks.map((t) => ({
      ...t,
      agents: t.agents.map((a) => (a.role === "lead" ? { ...a, status: "waiting" as const } : a)),
    })),
  }));
  const { user, openRemote } = await start({ remoteTasks: async () => waiting });
  await openRemote();
  const cards = () => within(screen.getByRole("region", { name: "会話" })).getAllByText("相手の PC で対応待ち");
  expect(cards()).toHaveLength(2);

  await user.type(await footer(), "急ぎではありません{Enter}");
  await screen.findByText("送信済み");

  expect(cards()).toHaveLength(2);
  const line = await remoteRow();
  expect(line.textContent).toContain("対応待ち");
  expect(screen.queryByRole("button", { name: /許可|拒否|回答|スキップ/ })).toBeNull();
});
