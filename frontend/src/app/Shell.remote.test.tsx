import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Api, ApiError, type MachineView, type WorkspaceView } from "../api/client";
import { fakeApi, pending } from "../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleWindows } from "../testing/fakeRemote";
import { renderWithApi } from "../testing/render";
import { sampleAgent, sampleChanges, sampleTask, sampleTimeline, sampleTree } from "../testing/samples";
import { stubScroll } from "../testing/stubScroll";
import type { AgentEvent, ConnectAgentEvents, OpenTarget } from "./agentEvents";
import type { Remote } from "./remote";
import { Shell } from "./Shell";

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const composer = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "あなたとして warden-tf に送信" });
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const settle = () => act(() => new Promise((r) => setTimeout(r, 200)));

// win-desktop のツリー。ワークスペースの名前も、タスクとエージェントの ID も手元と同じで、タスクの表示名だけが違う
const windowsTree: WorkspaceView[] = [
  { ...sampleTree[0], tasks: [{ ...sampleTask, title: "Windows のタスク" }], archivedTasks: [] },
];

const offline = (state: MachineView["state"] = "connecting") => ({ ...sampleWindows, state });
const lost = () => Promise.reject(new ApiError("unavailable", "接続が切れているため、実行できません"));

function start({
  local = {},
  windows = {},
  machines = [sampleLocal, sampleWindows],
}: { local?: Partial<Api>; windows?: Partial<Api>; machines?: MachineView[] } = {}) {
  const user = userEvent.setup();
  stubScroll();
  const localApi = fakeApi(local);
  const windowsApi = fakeApi({ tree: async () => windowsTree, ...windows });
  const remote = fakeRemote({ machines, apis: { [sampleWindows.id]: windowsApi } });
  // 手元の PC の通知を押したことにする
  let onEvent: (e: AgentEvent) => void = () => {};
  const events: ConnectAgentEvents = (listener) => {
    onEvent = listener;
    return () => {};
  };
  const openNotice = (taskId: string, agentId: string) =>
    act(() => onEvent({ type: "open", taskId, agentId, requestId: "" }));
  const result = renderWithApi(<Shell />, { api: localApi, remote, events });
  // win-desktop の状態を変えて知らせる
  const change = (machine: MachineView) =>
    act(async () => {
      remote.setMachines([sampleLocal, machine]);
      remote.emit({ type: "changed", machine: machine.id });
    });
  // win-desktop の通知を押したことにする
  const openWindowsNotice = (target: Partial<OpenTarget> = {}) =>
    act(() =>
      remote.emit({
        type: "open",
        machine: sampleWindows.id,
        target: { taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_01", ...target },
      }),
    );
  return { user, remote, change, openNotice, openWindowsNotice, ...result };
}

// ワークスペースのメニューから win-desktop の home-lab を開く
async function openWindows(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^ワークスペース/ }));
  const group = await screen.findByRole("group", { name: "win-desktop" });
  await user.click(await within(group).findByRole("button", { name: /^home-lab/ }));
  await heading("Windows のタスク");
}

test("PC が 1 台だけなら、メニューに見出しを出さず、PC の名前も出さない", async () => {
  const { user } = start({ machines: [sampleLocal] });
  await user.click(await screen.findByRole("button", { name: "ワークスペース home-lab" }));
  expect(screen.queryByText("この PC")).toBeNull();
  expect(screen.queryByText("macbook")).toBeNull();
});

test("同じ名前のワークスペースと同じ ID のタスクが 2 台にあっても、送信先と書きかけと時系列が混ざらない", async () => {
  const localSend = vi.fn(async () => {});
  const windowsSend = vi.fn(async () => {});
  const { user } = start({
    local: { send: localSend },
    windows: {
      send: windowsSend,
      timeline: async () => [{ ...sampleTimeline[0], kind: "error", text: "Windows の記録" }],
    },
  });
  await user.type(await composer(), "手元の書きかけ");

  await openWindows(user);
  expect(await screen.findByText("Windows の記録")).toBeTruthy();
  expect(await composer()).toHaveProperty("value", "");
  await user.type(await composer(), "Windows へ{Enter}");
  await waitFor(() => expect(windowsSend).toHaveBeenCalledWith(sampleAgent.id, "Windows へ", []));
  expect(localSend).not.toHaveBeenCalled();

  // ⌘ の番号は PC をまたいだ通し
  await user.keyboard("{Meta>}1{/Meta}");
  await heading("fix-warden-login");
  expect(await composer()).toHaveProperty("value", "手元の書きかけ");
  await user.keyboard("{Meta>}3{/Meta}");
  await heading("Windows のタスク");
});

test("手元以外では、サイドバーのワークスペース名の下と会話の見出しに PC の名前が出る", async () => {
  const { user } = start();
  await openWindows(user);
  expect(button("ワークスペース home-lab win-desktop")).toBeTruthy();
  expect(screen.getByText("リード ⇄ warden-tf ・ win-desktop")).toBeTruthy();
  await user.keyboard("{Meta>}1{/Meta}");
  await heading("fix-warden-login");
  expect(button("ワークスペース home-lab")).toBeTruthy();
});

test("対応待ちは全部の PC の分を数え、押すとその PC の会話を開く", async () => {
  const { user } = start();
  await user.click(await screen.findByRole("button", { name: "対応待ち 3 件" }));
  await user.click(button("warden-tf home-lab / Windows のタスク win-desktop"));
  await heading("Windows のタスク");
});

test("最後に見ていた PC と会話を PC ごとに覚える。手元のキーと値は今までのまま", async () => {
  const seen = { workspace: "task-mgmt", tasks: {} };
  localStorage.setItem("tsumugi.lastSeen", JSON.stringify(seen));
  localStorage.setItem("tsumugi.doneTasks", JSON.stringify([sampleTree[1].tasks[0].id]));
  const first = start();
  await heading("feat/login");
  expect(localStorage.getItem("tsumugi.lastMachine")).toBeNull();
  await openWindows(first.user);
  first.unmount();

  expect(JSON.parse(localStorage.getItem("tsumugi.lastSeen") ?? "")).toEqual(seen);
  expect(localStorage.getItem("tsumugi.lastMachine")).toBe(sampleWindows.id);
  start();
  await heading("Windows のタスク");
});

test("相手のイベントでは、その PC のクエリだけを取り直す", async () => {
  const localTree = vi.fn(async () => sampleTree);
  const windows = vi.fn(async () => windowsTree);
  const { remote } = start({ local: { tree: localTree }, windows: { tree: windows } });
  await waitFor(() => expect(windows).toHaveBeenCalledTimes(1));
  act(() => remote.emit({ type: "event", machine: sampleWindows.id, event: { type: "task", taskId: sampleTask.id } }));
  await waitFor(() => expect(windows).toHaveBeenCalledTimes(2));
  expect(localTree).toHaveBeenCalledTimes(1);
});

test("切れたら帯を出し、会話と書きかけを残して操作を止める。つなぎ直したら取り直す", async () => {
  const send = vi.fn(async () => {});
  let connected = true;
  let text = "前の記録";
  const timeline = vi.fn(async () => {
    if (!connected) return lost();
    return [{ ...sampleTimeline[0], kind: "error" as const, text }];
  });
  const { user, change, queryClient } = start({ windows: { send, timeline } });
  await openWindows(user);
  await user.type(await composer(), "書きかけ");

  connected = false;
  await change(offline());
  // 切れているあいだの取り直しに失敗しても、会話を消さない
  await act(() => queryClient.refetchQueries({ queryKey: ["machine", sampleWindows.id, "timeline"] }));
  expect(await screen.findByText("win-desktop との接続が切れました。再接続しています")).toBeTruthy();
  expect(screen.getByText("前の記録")).toBeTruthy();
  for (const name of ["送信", "停止", "ファイルを添付", "新しいタスク"]) {
    expect(button(name)).toHaveProperty("disabled", true);
  }
  await user.type(await composer(), "の続き{Enter}");
  expect(send).not.toHaveBeenCalled();
  expect(await composer()).toHaveProperty("value", "書きかけの続き");
  // 切れている PC の返事待ちは数えない
  expect(button("対応待ち 2 件")).toBeTruthy();

  connected = true;
  text = "新しい記録";
  await change(sampleWindows);
  expect(await screen.findByText("新しい記録")).toBeTruthy();
  expect(screen.queryByText(/接続が切れました/)).toBeNull();
  await user.click(button("送信"));
  await waitFor(() => expect(send).toHaveBeenCalledWith(sampleAgent.id, "書きかけの続き", []));
});

test("状態の違いに現れない短い切断でも、知らせが来たら取り直し、見ている会話を伝え直す", async () => {
  const timeline = vi.fn(async () => sampleTimeline);
  const setViewing = vi.fn(async () => {});
  const { user, change } = start({ windows: { timeline, setViewing } });
  await openWindows(user);
  await waitFor(() => expect(setViewing.mock.calls).toEqual([[sampleAgent.id]]));
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(1));
  await change(sampleWindows);
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(setViewing.mock.calls).toEqual([[sampleAgent.id], [sampleAgent.id]]));
});

test("見ている会話は見ている PC に伝え、離れた PC と、窓が後ろにあるあいだの相手には何も見ていないと伝える", async () => {
  const localViewing = vi.fn(async () => {});
  const setViewing = vi.fn(async () => {});
  const { user } = start({ local: { setViewing: localViewing }, windows: { setViewing } });
  await openWindows(user);
  await waitFor(() => expect(localViewing).toHaveBeenLastCalledWith(""));
  expect(setViewing).toHaveBeenLastCalledWith(sampleAgent.id);

  vi.mocked(document.hasFocus).mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("blur")));
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(""));
});

test("届いたか分からない送信は、文を残して理由を出し、送り直さずにその PC を取り直す", async () => {
  const message = "届いたか分かりません。画面を見て確かめてください";
  const send = vi.fn(() => Promise.reject(new ApiError("unknown_outcome", message, { machine: sampleWindows.id })));
  const timeline = vi.fn(async () => sampleTimeline);
  const localTimeline = vi.fn(async () => sampleTimeline);
  const { user } = start({ local: { timeline: localTimeline }, windows: { send, timeline } });
  await openWindows(user);
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(1));
  await user.type(await composer(), "進めて{Enter}");

  expect(await screen.findByText(message)).toBeTruthy();
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(2));
  expect(await composer()).toHaveProperty("value", "進めて");
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  expect(localTimeline).toHaveBeenCalledTimes(1);
});

test("つなぎ直したら、もう動いていないエージェントの「PR を依頼済み」を外す", async () => {
  let status: "working" | "idle" = "working";
  const tree = async (): Promise<WorkspaceView[]> => [
    {
      ...windowsTree[0],
      tasks: [{ ...windowsTree[0].tasks[0], agents: [{ ...sampleAgent, status }] }],
    },
  ];
  const { user, change } = start({
    windows: { tree, changes: async () => ({ ...sampleChanges, canOpenPullRequest: true }) },
  });
  await openWindows(user);
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));
  expect(await screen.findByRole("button", { name: "warden-tf の PR は依頼済み" })).toBeTruthy();

  // 切れているあいだにターンが終わった
  await change(offline());
  status = "idle";
  await change(sampleWindows);
  expect(await screen.findByRole("button", { name: "warden-tf の PR を作成" })).toHaveProperty("disabled", false);
});

test("起動したとき、最後に見ていた PC につながっていなければ状態を出し、メニューから手元へ移れる", async () => {
  localStorage.setItem("tsumugi.lastMachine", sampleWindows.id);
  const { user, change } = start({ machines: [sampleLocal, offline("offline")] });
  expect(await screen.findByText("win-desktop に接続できません。再接続を繰り返しています")).toBeTruthy();
  await change(sampleWindows);
  await heading("Windows のタスク");

  await user.click(button("ワークスペース home-lab win-desktop"));
  const group = screen.getByRole("group", { name: "この PC" });
  await user.click(within(group).getByRole("button", { name: /^home-lab/ }));
  await heading("fix-warden-login");
});

test("最後に見ていた PC が一覧から無くなっていたら、手元を開く", async () => {
  localStorage.setItem("tsumugi.lastMachine", "gone");
  start();
  await heading("fix-warden-login");
});

test("版が違う PC では、両方の版を出す", async () => {
  localStorage.setItem("tsumugi.lastMachine", sampleWindows.id);
  start({ machines: [sampleLocal, { ...offline("incompatible"), version: "2026.12.20.001" }] });
  expect(
    await screen.findByText(
      "win-desktop とはアプリのバージョンが違うため、接続できません（この PC: 2026.12.29.001、win-desktop: 2026.12.20.001）",
    ),
  ).toBeTruthy();
});

test("1 台が応答しなくても、手元は使える", async () => {
  const send = vi.fn(async () => {});
  const { user } = start({ local: { send }, windows: { tree: pending } });
  await heading("fix-warden-login");
  await user.type(await composer(), "進めて{Enter}");
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
});

test("ダイアログを開いたあとに見ている PC が変わっても、開いたときの PC のタスクを削除する", async () => {
  const localClose = vi.fn(async () => {});
  const windowsClose = vi.fn(async () => {});
  const { user, openNotice } = start({ local: { closeTask: localClose }, windows: { closeTask: windowsClose } });
  await openWindows(user);
  await user.click(button("タスクのメニュー"));
  await user.click(button("タスクを削除"));
  const dialog = await screen.findByRole("dialog", { name: "タスクを削除（win-desktop）" });
  openNotice(sampleTask.id, sampleAgent.id);
  await screen.findByRole("heading", { level: 1, name: "fix-warden-login", hidden: true });
  await user.click(await within(dialog).findByRole("button", { name: "タスクを削除" }));
  await waitFor(() => expect(windowsClose).toHaveBeenCalledWith(sampleTask.id));
  expect(localClose).not.toHaveBeenCalled();
});

// 通知の確認(req_01)の枠
const requestCard = async () =>
  (await screen.findByText("Bash git push origin fix-warden-login")).closest<HTMLElement>('[tabindex="-1"]');

test("別の PC の通知を押すと、その PC の会話に切り替え、確認にフォーカスを置く", async () => {
  // どちらの PC にも同じ ID の会話と確認がある
  const { openWindowsNotice } = start();
  await heading("fix-warden-login");
  openWindowsNotice();
  await heading("Windows のタスク");
  const card = await requestCard();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test("通知を押した PC の一覧がまだ無ければ、先にその PC へ移って待ち、取れたら会話を開く", async () => {
  let answer: (tree: WorkspaceView[]) => void = () => {};
  const tree = () => new Promise<WorkspaceView[]>((resolve) => (answer = resolve));
  const { openWindowsNotice } = start({ windows: { tree } });
  await heading("fix-warden-login");
  openWindowsNotice();
  await waitFor(() => expect(screen.queryByRole("heading", { name: "fix-warden-login" })).toBeNull());
  await act(async () => answer(windowsTree));
  await heading("Windows のタスク");
  const card = await requestCard();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test("通知を押した PC が切れていて一覧も無ければ、接続の状態を出し、つながったら会話を開く", async () => {
  const { openWindowsNotice, change } = start({ machines: [sampleLocal, offline("offline")] });
  await heading("fix-warden-login");
  openWindowsNotice();
  expect(await screen.findByText("win-desktop に接続できません。再接続を繰り返しています")).toBeTruthy();
  await change(sampleWindows);
  await heading("Windows のタスク");
});

test("切れていても、前に取れた一覧に通知の会話があれば、帯を出して開く", async () => {
  const { openWindowsNotice, change } = start();
  await screen.findByRole("button", { name: "対応待ち 3 件" });
  await change(offline("offline"));
  openWindowsNotice();
  await heading("Windows のタスク");
  expect(await screen.findByText("win-desktop との接続が切れました。再接続しています")).toBeTruthy();
});

test("通知の会話がその PC に無ければ、最後に見ていた会話を出し、一覧に出たら開く", async () => {
  const added = { ...sampleTask, id: "t-new", title: "増えたタスク", agents: [{ ...sampleAgent, id: "a-new" }] };
  let tree = windowsTree;
  const { remote, openWindowsNotice } = start({ windows: { tree: async () => tree } });
  await heading("fix-warden-login");
  openWindowsNotice({ taskId: added.id, agentId: "a-new" });
  await heading("Windows のタスク");
  expect(screen.queryByRole("alert")).toBeNull();

  tree = [{ ...windowsTree[0], tasks: [...windowsTree[0].tasks, added] }];
  act(() => remote.emit({ type: "event", machine: sampleWindows.id, event: { type: "task", taskId: added.id } }));
  await heading("増えたタスク");
});

test("通知の会話を待っているあいだに自分で会話を選んだら、あとから一覧が取れても引き戻さない", async () => {
  const { user, openWindowsNotice, change } = start({ machines: [sampleLocal, offline("offline")] });
  await heading("fix-warden-login");
  openWindowsNotice();
  await screen.findByText(/win-desktop に接続できません/);
  await user.keyboard("{Meta>}1{/Meta}");
  await heading("fix-warden-login");
  await change(sampleWindows);
  await screen.findByRole("button", { name: "対応待ち 3 件" });
  await settle();
  await heading("fix-warden-login");
});

test("もうつなぐ相手でない PC の通知では、何も変えない。あとでつなぎ直しても引き戻さない", async () => {
  const { openWindowsNotice, change } = start({ machines: [sampleLocal] });
  await heading("fix-warden-login");
  await settle();
  openWindowsNotice();
  await settle();
  await heading("fix-warden-login");
  expect(localStorage.getItem("tsumugi.lastMachine")).toBeNull();

  await change(sampleWindows);
  await screen.findByRole("button", { name: "対応待ち 3 件" });
  await settle();
  await heading("fix-warden-login");
});

// 描くたびに変わる Radix と React の ID を除いた画面
const drawn = () => document.body.innerHTML.replace(/(radix-)?_r_[0-9a-z]+_/g, "ID");

test("つなぐ相手が無ければ、画面も localStorage に書くものも、リモートの依存が無いときと同じ", async () => {
  const record = async (remote: Remote | undefined) => {
    localStorage.clear();
    const user = userEvent.setup();
    const setViewing = vi.fn<Api["setViewing"]>(async () => {});
    renderWithApi(<Shell />, { api: fakeApi({ setViewing }), remote });
    const states: string[] = [];
    await heading("fix-warden-login");
    await composer();
    await settle();
    states.push(drawn());
    for (const name of ["ワークスペース home-lab", /^対応待ち/, "タスクのメニュー"]) {
      await user.click(button(name));
      await settle();
      states.push(drawn());
      await user.keyboard("{Escape}");
    }
    await user.keyboard("{Meta>}2{/Meta}");
    await heading("feat/login");
    await settle();
    states.push(drawn());
    const stored = Object.entries(localStorage).sort();
    cleanup();
    return { states, stored, viewing: setViewing.mock.calls };
  };
  const without = await record(undefined);
  expect(await record(fakeRemote({ machines: [sampleLocal] }))).toEqual(without);
});
