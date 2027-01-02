import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentStatus, AgentView, Api, TaskView, WorkspaceView } from "../api/client";
import { advance } from "../testing/advance";
import { failing, fakeApi, pending } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import {
  sampleAgent,
  sampleBlockers,
  sampleManyWorkspaces,
  sampleLead,
  sampleSettings,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../testing/samples";
import { stubScroll } from "../testing/stubScroll";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { clearNotice, useNotice } from "./notice";
import { Shell } from "./Shell";
import type { WindowFrame } from "./windowFrame";

// 最後に見ていたものは localStorage に残るので、テストごとに消す
beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());
afterEach(() => vi.restoreAllMocks());

const sidebar = () => screen.getByRole("navigation", { name: "ワークスペースとタスク" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
// 一覧で今のワークスペースになっている行
const currentWorkspace = (name: string) => screen.findByRole("button", { name, current: "location" });
// 一覧を閉じているときだけ出る、見出しの左のアイコン
const switcher = (workspace: string) => screen.findByRole("button", { name: `ワークスペース ${workspace}` });
// 見出しのタスク名
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const row = (name: string | RegExp) => within(sidebar()).findByRole("button", { name });
const noDialog = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

// 会話を開くと少し後に入力欄へフォーカスが移る。それより速く押し進めると、途中でフォーカスを奪われる
async function composerFocused(agent: string) {
  const composer = await screen.findByRole("textbox", { name: `あなたとして ${agent} に送信` });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  return composer;
}

// 起動して、先頭のタスクの会話が開くのを待つ
async function start(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const result = renderWithApi(<Shell />, { api: fakeApi(overrides) });
  await composerFocused("warden-tf");
  return { user, ...result };
}

// 閉じると、その後のツリーから消える Api
function closing(): Partial<Api> {
  let tree: WorkspaceView[] = sampleTree;
  return {
    tree: async () => tree,
    closeTask: async (id) => {
      tree = tree.map((w) => ({ ...w, tasks: w.tasks.filter((t) => t.id !== id) }));
    },
    closeWorkspace: async (name) => {
      tree = tree.filter((w) => w.name !== name);
      return { dirKept: false, dir: "" };
    },
  };
}

async function confirmClose(user: ReturnType<typeof userEvent.setup>, dialogName: string, buttonName: string) {
  const dialog = await screen.findByRole("dialog", { name: dialogName });
  const close = await within(dialog).findByRole("button", { name: buttonName });
  await waitFor(() => expect(close).toHaveProperty("disabled", false));
  await user.click(close);
  await noDialog();
}

test("起動すると、先頭のワークスペースの先頭のタスクの会話が出る", async () => {
  await start();
  expect(await heading("fix-warden-login")).toBeTruthy();
  expect(await currentWorkspace("home-lab")).toBeTruthy();
  expect(screen.getByText("リード ⇄ warden-tf")).toBeTruthy();
  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
});

test("最後に見ていたワークスペースとタスクを、起動したときに開く", async () => {
  const [task] = sampleTree[1].tasks;
  localStorage.setItem(
    "tsumugi.lastSeen",
    JSON.stringify({ workspace: "task-mgmt", tasks: { "task-mgmt": { taskId: task.id, agentId: task.agents[0].id } } }),
  );
  renderWithApi(<Shell />);
  expect(await heading("feat/login")).toBeTruthy();
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
});

test("ワークスペースを替えて戻ると、最後に見ていたエージェントの会話に戻る", async () => {
  const { user } = await start();
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  await user.click(await row("aurora 対応待ち"));
  expect(await screen.findByText("リード ⇄ aurora")).toBeTruthy();

  await user.click(await row("task-mgmt"));
  expect(await heading("feat/login")).toBeTruthy();
  await user.click(await row("home-lab"));

  expect(await heading("コールバックを揃える")).toBeTruthy();
  expect(screen.getByText("リード ⇄ aurora")).toBeTruthy();
});

test("⌘2 で 2 番目のワークスペースへ移り、そのあとも ⌘1 は 1 番目のまま", async () => {
  // 入力欄にフォーカスがあっても効く
  const { user } = await start();
  await user.keyboard("{Meta>}2{/Meta}");
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
  await user.keyboard("{Meta>}1{/Meta}");
  expect(await currentWorkspace("home-lab")).toBeTruthy();
});

const searchBox = () => screen.getByRole("combobox", { name: "検索" });
const option = (name: string | RegExp) => screen.findByRole("option", { name });
const press = (user: User, keys: string) => user.keyboard(keys);

// ⌘O で検索を出し、打って、欄にフォーカスがある状態にする
async function openSearch(user: User, text = "") {
  await press(user, "{Meta>}o{/Meta}");
  await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  if (text) await user.keyboard(text);
}

test("⌘O で検索が出て欄にフォーカスが入り、Esc で閉じると元の場所に戻る。一覧は開閉しない", async () => {
  const { user } = await start();
  const composer = await composerFocused("warden-tf");
  await openSearch(user);
  await user.keyboard("{Escape}");
  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(composer));

  await user.click(button("サイドバー"));
  await openSearch(user);
  expect(screen.queryByRole("navigation")).toBeNull();
});

test.each([false, true])("検索のボタン(一覧を閉じている: %s)から開き、閉じるとボタンに戻る", async (closed) => {
  const { user } = await start();
  if (closed) await user.click(button("サイドバー"));
  fireEvent.click(button("検索"));
  await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  await user.keyboard("{Escape}");
  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("検索")));
});

test("↑↓ で選び、Enter でタスクの会話を開いて、入力欄にフォーカスが移る", async () => {
  const { user } = await start();
  await openSearch(user, "login");
  expect((await option(/^fix-warden-login/)).getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{ArrowDown}");
  expect((await option(/^feat\/login/)).getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{ArrowDown}{ArrowUp}{ArrowDown}{ArrowDown}{Enter}");
  await noDialog();
  expect(await heading("feat/login")).toBeTruthy();
  await composerFocused("harbor");
});

test("クリックで、いま開いているタスクを選んでも入力欄にフォーカスが移る", async () => {
  const { user } = await start();
  await openSearch(user, "fix-warden");
  await user.click(await option(/^fix-warden-login/));
  await noDialog();
  await composerFocused("warden-tf");
});

test("ワークスペースを選ぶと、⌘2 と同じくそこへ移る", async () => {
  const { user } = await start();
  await openSearch(user, "task-mgmt");
  await user.keyboard("{Enter}");
  await noDialog();
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
  await composerFocused("harbor");
});

test("グループを選ぶと、閉じていた一覧を出し、親を開いて行にフォーカスを置く。会話は変えない", async () => {
  localStorage.setItem("tsumugi.collapsed", '["ws:home-lab"]');
  const { user } = await start();
  await user.click(button("サイドバー"));
  await openSearch(user, "認証");
  await user.keyboard("{Enter}");
  await noDialog();
  await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe("group:auth-group"));
  expect(sidebar()).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "fix-warden-login" })).toBeTruthy();
});

test("対応待ちを出している間にグループを選ぶと、タスクの一覧に戻る", async () => {
  const { user } = await start();
  await user.click(button("対応待ち 2 件"));
  await openSearch(user, "認証");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe("group:auth-group"));
  expect(screen.queryByRole("heading", { name: "対応待ち" })).toBeNull();
});

test.each([[{ isComposing: true }], [{ keyCode: 229 }]])("変換中(%o)の Enter と Esc は効かない", async (composing) => {
  const { user } = await start();
  await openSearch(user, "feat");
  await option(/^feat\/login/);
  fireEvent.keyDown(searchBox(), { key: "Enter", ...composing });
  fireEvent.keyDown(searchBox(), { key: "Escape", ...composing });
  expect(searchBox()).toBeTruthy();
  expect(screen.queryByRole("heading", { level: 1, name: "feat/login" })).toBeNull();
});

test("当たらなければ「見つかりません」を出す", async () => {
  const { user } = await start();
  await openSearch(user);
  expect(screen.queryByText("見つかりません")).toBeNull();
  await user.keyboard("zzz");
  expect(await screen.findByText("見つかりません")).toBeTruthy();
});

test("ワークスペースが 1 つも無くても、⌘O で検索が出る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />, { api: fakeApi({ tree: async () => [] }) });
  await screen.findByText("ワークスペースを作成しましょう");
  await openSearch(user);
});

test("一覧を閉じると、開閉と新しいタスクとワークスペースのアイコンが見出しの左に残り、アイコンから切り替えられる", async () => {
  const { user } = await start();
  const toggle = button("サイドバー");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: "ワークスペース home-lab" })).toBeNull();

  await user.click(toggle);
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(button("サイドバー")).toBe(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(button("対応待ち 2 件")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "新しいタスク" })).toHaveLength(1);

  await user.click(button("ワークスペース home-lab"));
  const menu = screen.getByRole("dialog", { name: "ワークスペース" });
  await user.click(within(menu).getByRole("button", { name: /^task-mgmt/ }));
  expect(await heading("feat/login")).toBeTruthy();
  expect(await switcher("task-mgmt")).toBeTruthy();
});

test("⌘⇧S で一覧を開閉する。消える場所にあったフォーカスは開閉のボタンへ移り、残るボタンのフォーカスは動かない", async () => {
  const { user } = await start();
  const keys = () => press(user, "{Meta>}{Shift>}S{/Shift}{/Meta}");
  const toggle = button("サイドバー");

  act(() => button("home-lab の開閉").focus());
  await keys();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(document.activeElement).toBe(toggle);

  // 閉じているあいだだけ上端にある、ワークスペースのボタン
  button("ワークスペース home-lab").focus();
  await keys();
  expect(sidebar()).toBeTruthy();
  expect(document.activeElement).toBe(toggle);

  const pencil = button("新しいタスク");
  pencil.focus();
  await keys();
  expect(document.activeElement).toBe(pencil);
});

test("Windows では ⌘ の代わりに Ctrl で操作し、title にも Ctrl+ の形で出す", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />, { platform: "windows" });
  await composerFocused("warden-tf");
  const toggle = button("サイドバー");
  expect(toggle.getAttribute("title")).toBe("サイドバー Ctrl+Shift+S");
  expect(button("検索").getAttribute("title")).toBe("検索 Ctrl+O");

  await press(user, "{Meta>}{Shift>}S{/Shift}{/Meta}");
  expect(sidebar()).toBeTruthy();
  await press(user, "{Control>}{Shift>}S{/Shift}{/Control}");
  expect(screen.queryByRole("navigation")).toBeNull();
  await press(user, "{Control>}{Shift>}S{/Shift}{/Control}");
  expect(sidebar()).toBeTruthy();

  await press(user, "{Control>}o{/Control}");
  await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  await user.keyboard("{Escape}");
  await noDialog();

  await press(user, "{Control>}2{/Control}");
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
  await press(user, "{Control>}1{/Control}");
  expect(await currentWorkspace("home-lab")).toBeTruthy();
});

test.each(["mac", "windows"] as const)("%s の開閉のボタンは、左端の列の右に置く", async (platform) => {
  renderWithApi(<Shell />, { platform });
  await composerFocused("warden-tf");
  expect(button("サイドバー").parentElement?.style.left).toBe("98px");
});

const waitingHeading = () => screen.queryByRole("heading", { name: "対応待ち" });

test("対応待ちを押すと一覧が替わり、会話は替わらない。行を押すと会話が替わり、入力欄にフォーカスが移る", async () => {
  const { user } = await start();
  await press(user, "{Meta>}2{/Meta}");
  expect(await heading("feat/login")).toBeTruthy();

  await user.click(button("対応待ち 2 件"));
  expect(waitingHeading()).toBeTruthy();
  expect(await heading("feat/login")).toBeTruthy();
  await user.click(button("aurora home-lab / コールバックを揃える"));

  expect(await heading("コールバックを揃える")).toBeTruthy();
  expect(screen.getByText("リード ⇄ aurora")).toBeTruthy();
  await composerFocused("aurora");
  // 会話を選んでも、対応待ちのまま
  expect(waitingHeading()).toBeTruthy();
  await user.click(button("タスク"));
  expect(await currentWorkspace("home-lab")).toBeTruthy();
  expect(await row("aurora 対応待ち")).toHaveProperty("ariaCurrent", "true");
});

test("対応待ちで、いま開いている会話を選んでも、入力欄にフォーカスが移る", async () => {
  const { user } = await start();
  await user.click(button("対応待ち 2 件"));
  await user.click(button("warden-tf home-lab / fix-warden-login"));
  await composerFocused("warden-tf");
});

test("一覧を閉じて対応待ちを押すと、一覧が開く", async () => {
  const { user } = await start();
  await user.click(button("サイドバー"));
  await user.click(button("対応待ち 2 件"));
  expect(sidebar()).toBeTruthy();
  expect(waitingHeading()).toBeTruthy();
});

test("⌘2 は、2 番目のワークスペースの最後に見ていた会話を開き、たたんであれば開く", async () => {
  const { user } = await start();
  await user.click(button("task-mgmt の開閉"));
  expect(screen.queryByRole("button", { name: /^feat\/login/ })).toBeNull();
  await press(user, "{Meta>}2{/Meta}");
  expect(await heading("feat/login")).toBeTruthy();
  expect(button("task-mgmt の開閉").getAttribute("aria-expanded")).toBe("true");
});

test("空のワークスペースの名前を押すと空の画面が出て、上端の新しいタスクはそれを選んで開く", async () => {
  const { user } = await start({ tree: async () => sampleManyWorkspaces });
  await user.click(await row("blog"));
  expect(screen.getByText("blog で何を進めますか?")).toBeTruthy();
  expect(screen.getByText(/一覧の上のボタンから/)).toBeTruthy();
  await user.click(button("新しいタスク"));
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
  expect(within(dialog).getByRole("combobox", { name: "ワークスペース" })).toHaveProperty("value", "blog");
});

const panel = () => screen.queryByRole("complementary", { name: "タスクの様子" });
const resize = (width: number) =>
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });

test("狭い窓では右のパネルを隠し、開くと重ねて出して外を押すと閉じ、広げると元の選択に戻る", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  resize(1100);
  expect(panel()).toBeNull();
  await user.click(button("右のパネル"));
  expect(panel()).toBeTruthy();
  await user.click(screen.getByRole("heading", { level: 1 }));
  expect(panel()).toBeNull();
  resize(1280);
  expect(panel()).toBeTruthy();
});

test("さらに狭い窓では一覧も隠し、開くと重ねて出して、会話を選ぶと閉じる", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  resize(800);
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(button("サイドバー"));
  await user.click(await row("add-renovate 作業中"));
  expect(await heading("add-renovate")).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  resize(1280);
  expect(sidebar()).toBeTruthy();
});

test("重ねた一覧は、行のメニューを開いても閉じない", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  resize(800);
  await user.click(button("サイドバー"));
  await user.click(button("add-renovate のメニュー"));
  await user.click(button("グループへ移動"));
  expect(sidebar()).toBeTruthy();
});

test("「グループへ移動」の「新しいグループ」は、作ったグループへそのタスクを移す", async () => {
  const createGroup = vi.fn(async (_: string, title: string) => ({ id: "made", title }));
  const moveTask = vi.fn(async () => {});
  const { user } = await start({ createGroup, moveTask });
  await user.click(button("タスクのメニュー"));
  await user.click(button("グループへ移動"));
  await user.click(button("新しいグループ"));
  const dialog = await screen.findByRole("dialog", { name: "新しいグループ" });
  await user.type(within(dialog).getByRole("textbox", { name: "名前" }), "通知{Enter}");
  await waitFor(() => expect(moveTask).toHaveBeenCalledWith(sampleTask.id, "made"));
  expect(createGroup).toHaveBeenCalledWith("home-lab", "通知");
});

test("右のパネルは既定で開いている。一度開閉すると、タスクを替えてもその選択のまま", async () => {
  const { user } = await start();
  const panel = () => screen.queryByRole("complementary", { name: "タスクの様子" });
  expect(panel()).toBeTruthy();
  await user.click(await row("add-renovate 作業中"));
  expect(panel()).toBeTruthy();

  await user.click(button("右のパネル"));
  expect(panel()).toBeNull();
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  expect(panel()).toBeNull();
  await user.click(button("右のパネル"));
  await user.click(await row("fix-warden-login 対応待ち"));
  expect(panel()).toBeTruthy();
});

test("見ていたタスクを閉じると、残りの先頭が開き、その入力欄にフォーカスが入る", async () => {
  const { user } = await start(closing());
  await user.click(button("タスクのメニュー"));
  await user.click(button("タスクを削除"));
  await confirmClose(user, "タスクを削除", "タスクを削除");

  expect(await heading("コールバックを揃える")).toBeTruthy();
  await composerFocused("リード");
});

test("見ていないタスクを行のメニューから閉じると、見ている会話はそのままで、フォーカスは本体に移る", async () => {
  const { user } = await start(closing());
  await user.click(button("add-renovate のメニュー"));
  await user.click(button("タスクを削除"));
  await confirmClose(user, "タスクを削除", "タスクを削除");

  // 開いた元の「…」は行ごと消えている
  expect(screen.queryByRole("button", { name: "add-renovate のメニュー" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
  expect(await heading("fix-warden-login")).toBeTruthy();
});

test("見ていたワークスペースを閉じると、残りの先頭が開く。同じ名前で作り直されても、そこへは戻らない", async () => {
  const { user, queryClient } = await start(closing());
  // 選んだことを覚えさせる(起動して出ているだけでは、まだ何も覚えていない)
  await user.click(await row("fix-warden-login 対応待ち"));
  await user.click(button("home-lab のメニュー"));
  await user.click(button("home-lab を削除"));
  await confirmClose(user, "home-lab を削除しますか?", "ワークスペースを削除");

  expect(await heading("feat/login")).toBeTruthy();
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();

  act(() => queryClient.setQueryData(["tree"], [sampleTree[1], { ...sampleTree[0], tasks: [] }]));
  expect(await row("home-lab")).toBeTruthy();
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
});

test("選んでいたワークスペースがツリーから消えると、残りの先頭が開く", async () => {
  const { queryClient } = await start();
  act(() => queryClient.setQueryData(["tree"], [sampleTree[1]]));
  expect(await heading("feat/login")).toBeTruthy();
});

test("ワークスペースを閉じるシートで止まるタスクを開くと、シートを閉じてそのタスクの会話を出す", async () => {
  const { user } = await start({ checkClose: async () => sampleBlockers });
  await user.click(button("home-lab のメニュー"));
  await user.click(button("home-lab を削除"));
  const sheet = await screen.findByRole("dialog", { name: "home-lab を削除しますか?" });
  await user.click(await within(sheet).findByRole("button", { name: "そのタスクを開く（コールバックを揃える）" }));

  await noDialog();
  expect(await screen.findByText("あなた ⇄ リード")).toBeTruthy();
});

test("一覧の行のメニューの「名前を変える」で、そのタスクが開き、見出しが欄になってフォーカスが入る", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { user } = await start();
  await user.click(button("コールバックを揃える のメニュー"));
  await user.click(button("名前を変更"));

  const field = await screen.findByRole("textbox", { name: "タスク名" });
  expect(field).toHaveProperty("value", "コールバックを揃える");
  expect(screen.getByText("あなた ⇄ リード")).toBeTruthy();
  // 会話の入力欄がフォーカスを取る時間が過ぎても奪われない
  await advance(120);
  expect(document.activeElement).toBe(field);
});

test("見出しのメニューの「名前を変える」で決めた名前が、見出しと一覧に出る", async () => {
  let title = sampleTask.title;
  const { user } = await start({
    tree: async () =>
      sampleTree.map((w) => ({ ...w, tasks: w.tasks.map((t) => (t.id === sampleTask.id ? { ...t, title } : t)) })),
    renameTask: async (_, next) => void (title = next),
  });
  await user.click(button("タスクのメニュー"));
  await user.click(button("名前を変更"));
  await screen.findByRole("textbox", { name: "タスク名" });
  await user.keyboard("ログインの修正{Enter}");

  expect(await heading("ログインの修正")).toBeTruthy();
  expect(await row("ログインの修正 対応待ち")).toBeTruthy();
});

test("名前を変えている途中で ⌘2 で別のワークスペースへ移ると、変えずに終わり、戻っても欄は出ない", async () => {
  const renameTask = vi.fn(async () => {});
  const { user } = await start({ renameTask });
  await user.click(button("タスクのメニュー"));
  await user.click(button("名前を変更"));
  await screen.findByRole("textbox", { name: "タスク名" });
  await user.keyboard("書きかけ{Meta>}2{/Meta}");
  expect(await heading("feat/login")).toBeTruthy();
  await user.keyboard("{Meta>}1{/Meta}");

  expect(await heading("fix-warden-login")).toBeTruthy();
  expect(renameTask).not.toHaveBeenCalled();
});

// 見出しのメニューから、名前を変える欄を出す
async function startRename(overrides: Partial<Api> = {}) {
  const result = await start(overrides);
  await result.user.click(button("タスクのメニュー"));
  await result.user.click(button("名前を変更"));
  await screen.findByRole("textbox", { name: "タスク名" });
  return result;
}

test.each(["{Enter}", "{Escape}"])(
  "名前の変更を %s で終えると、会話の入力欄にフォーカスが移り、改行は入らない",
  async (key) => {
    const { user } = await startRename();
    await user.keyboard(`ログインの修正${key}`);

    expect(await heading("fix-warden-login")).toBeTruthy();
    const composer = screen.getByRole("textbox", { name: "あなたとして warden-tf に送信" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe("");
  },
);

test("名前の変更を外を押して終えたときは、押した先からフォーカスを奪わない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { user } = await startRename();
  await user.click(button("右のパネル"));

  expect(await heading("fix-warden-login")).toBeTruthy();
  await advance(120);
  expect(document.activeElement).toBe(button("右のパネル"));
});

test("行のメニューから「タスクを閉じる」を開いて Escape で閉じると、フォーカスが行の「…」に戻る", async () => {
  const { user } = await start();
  await user.click(button("コールバックを揃える のメニュー"));
  await user.click(button("タスクを削除"));
  expect(await screen.findByRole("dialog", { name: "タスクを削除" })).toBeTruthy();
  await user.keyboard("{Escape}");

  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("コールバックを揃える のメニュー")));
  expect(await heading("fix-warden-login")).toBeTruthy();
});

test("見出しのメニューから「タスクを閉じる」を開いて Escape で閉じると、フォーカスがメニューのボタンに戻る", async () => {
  const { user } = await start();
  await user.click(button("タスクのメニュー"));
  await user.click(button("タスクを削除"));
  expect(await screen.findByRole("dialog", { name: "タスクを削除" })).toBeTruthy();
  await user.keyboard("{Escape}");

  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("タスクのメニュー")));
});

test("設定を開いて Escape で閉じると、フォーカスが「設定」に戻る", async () => {
  const { user } = await start();
  await user.click(button("設定"));
  // 読み込み中から読み込み後に変わっても、同じダイアログのまま
  expect(await screen.findByRole("spinbutton")).toBeTruthy();
  await user.keyboard("{Escape}");

  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("設定")));
});

const settings = () => screen.getByRole("dialog", { name: "設定" });

test("ワークスペースの行のメニューの「ワークスペースの設定」でそのページが開き、閉じるとメニューのボタンにフォーカスが戻る", async () => {
  const openPolicy = vi.fn(async () => {});
  const { user } = await start({ openPolicy });
  await pick(user, "home-lab のメニュー", "ワークスペースの設定");
  const page = await within(settings()).findByRole("region", { name: "home-lab" });
  await user.click(within(page).getByRole("button", { name: "方針を開く" }));
  await waitFor(() => expect(openPolicy).toHaveBeenCalledWith("home-lab"));

  await user.keyboard("{Escape}");
  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("home-lab のメニュー")));
});

test.each([
  ["名前を変更", /名前/],
  ["方針を編集", "home-lab の方針"],
  ["home-lab を削除", "home-lab を削除しますか?"],
])("設定の「%s」は手前に開き、Esc でそれだけが閉じて、押したボタンへフォーカスが戻る", async (name, title) => {
  const { user } = await start();
  await pick(user, "home-lab のメニュー", "ワークスペースの設定");
  const frame = settings();
  const opener = within(frame).getByRole("button", { name });
  // macOS の WebKit と同じく、押してもフォーカスを当てない
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: title });
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(settings()).toBe(frame);
  await user.keyboard("{Escape}");
  await noDialog();
});

test("設定の「リモート接続を開く」は手前に開き、Esc でそれだけが閉じて、押したボタンへフォーカスが戻る", async () => {
  const { user } = await start({ settings: async () => ({ ...sampleSettings, remote: true }) });
  await user.click(button("設定"));
  await user.click(within(settings()).getByRole("button", { name: "リモート接続" }));
  const opener = await within(settings()).findByRole("button", { name: "リモート接続を開く" });
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: "リモート接続" });
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(settings()).toBeTruthy();
});

test("設定から見ているワークスペースを削除すると、設定は開いたまま「全般」へ移る", async () => {
  const { user } = await start(closing());
  await pick(user, "home-lab のメニュー", "ワークスペースの設定");
  await user.click(within(settings()).getByRole("button", { name: "home-lab を削除" }));
  const sheet = await screen.findByRole("dialog", { name: "home-lab を削除しますか?" });
  const remove = within(sheet).getByRole("button", { name: "ワークスペースを削除" });
  await waitFor(() => expect(remove).toHaveProperty("disabled", false));
  await user.click(remove);

  expect(await screen.findByRole("region", { name: "全般" })).toBeTruthy();
  await waitFor(() => expect(settings().contains(document.activeElement)).toBe(true));
});

test("設定から開いた削除のシートで止まるタスクを開くと、設定も閉じてその会話を出す", async () => {
  const { user } = await start({ checkClose: async () => sampleBlockers });
  await pick(user, "home-lab のメニュー", "ワークスペースの設定");
  await user.click(within(settings()).getByRole("button", { name: "home-lab を削除" }));
  const sheet = await screen.findByRole("dialog", { name: "home-lab を削除しますか?" });
  await user.click(await within(sheet).findByRole("button", { name: "そのタスクを開く（コールバックを揃える）" }));

  await noDialog();
  expect(await screen.findByText("あなた ⇄ リード")).toBeTruthy();
});

test("ワークスペースの作成中に Esc で閉じて設定を開いたら、作成が終わっても設定は閉じない", async () => {
  let finish = () => {};
  let tree = sampleTree;
  const createWorkspace = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const { user } = await start({ createWorkspace, tree: async () => tree });
  await user.click(button("新しいワークスペース"));
  const creating = await screen.findByRole("dialog", { name: "新しいワークスペース" });
  await user.type(within(creating).getByLabelText("名前"), "blog{Enter}");
  await waitFor(() => expect(createWorkspace).toHaveBeenCalledWith("blog"));
  await user.keyboard("{Escape}");
  await noDialog();
  await user.click(screen.getByRole("button", { name: "設定" }));
  await screen.findByRole("dialog", { name: "設定" });

  tree = [...sampleTree, { ...sampleTree[1], name: "blog", title: "blog", tasks: [], archivedTasks: [] }];
  finish();
  // ダイアログを閉じる処理のあとで、作ったワークスペースへ移る。裏の画面なので hidden で引く
  expect(await screen.findByRole("button", { name: "blog", current: "location", hidden: true })).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "設定" })).toBeTruthy();
});

test("鉛筆で選んでいるワークスペースにタスクを作ると、その会話が開き、次に起動したときもそこを開く", async () => {
  const created = {
    ...sampleTeamTask,
    id: "00000000-0000-4000-8000-000000000199",
    name: "new-task",
    title: "new-task",
    agents: [sampleLead, sampleTeamAgent],
  };
  let tree = sampleTree;
  const api: Partial<Api> = {
    tree: async () => tree,
    createTask: async () => {
      tree = [{ ...sampleTree[0], tasks: [...sampleTree[0].tasks, created] }, sampleTree[1]];
      return created;
    },
  };
  const { user, unmount } = await start(api);
  await user.click(button("新しいタスク"));
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
  await user.type(within(dialog).getByRole("textbox", { name: "タスク名" }), "new-task");
  await user.type(within(dialog).getByRole("textbox", { name: "リポジトリ" }), "tsumugi{Enter}");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  expect(await heading("new-task")).toBeTruthy();

  unmount();
  renderWithApi(<Shell />, { api: fakeApi(api) });
  expect(await heading("new-task")).toBeTruthy();
});

test("ワークスペースが無いとき、画面の本体のボタンも鉛筆も、ワークスペースを作るダイアログを開く", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />, { api: fakeApi({ tree: async () => [] }) });
  expect(await screen.findByText("ワークスペースを作成しましょう")).toBeTruthy();

  await user.click(within(screen.getByRole("main")).getByRole("button", { name: "ワークスペースを作成" }));
  expect(await screen.findByRole("dialog", { name: "新しいワークスペース" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await noDialog();
  await user.click(button("新しいタスク"));
  expect(await screen.findByRole("dialog", { name: "新しいワークスペース" })).toBeTruthy();
});

// 作ると、その後のツリーに足される Api
function creating(initial: WorkspaceView[]): Partial<Api> {
  let tree = initial;
  return {
    tree: async () => tree,
    createWorkspace: async (name) =>
      void (tree = [
        ...tree,
        {
          name,
          title: name,
          dir: `/Users/me/dev/workspaces/${name}`,
          repos: [],
          specReview: true,
          sandbox: true,
          groups: [],
          tasks: [],
          archivedTasks: [],
        },
      ]),
  };
}

test.each([
  ["一覧の最後のボタン", sampleTree, ["新しいワークスペース"]],
  ["ワークスペースが無いときの鉛筆", [], ["新しいタスク"]],
  ["空の画面のボタン", [], ["ワークスペースを作成"]],
])("%sからワークスペースを作ると、そこへ移る", async (_, tree, path) => {
  const user = userEvent.setup();
  renderWithApi(<Shell />, { api: fakeApi(creating(tree)) });
  await (tree.length > 0 ? composerFocused("warden-tf") : screen.findByText("ワークスペースを作成しましょう"));
  for (const name of path) await user.click(await screen.findByRole("button", { name }));
  await user.type(await screen.findByRole("textbox", { name: "名前" }), " blog {Enter}");

  await noDialog();
  expect(await currentWorkspace("blog")).toBeTruthy();
  expect(screen.getByText("blog で何を進めますか?")).toBeTruthy();
});

const composerValue = async (agent: string) => {
  const composer = await screen.findByRole("textbox", { name: `あなたとして ${agent} に送信` });
  return (composer as HTMLTextAreaElement).value;
};

test("書きかけの文は会話ごとに残り、ほかの会話へ移って戻ると続きから書ける", async () => {
  const { user } = await start();
  await user.keyboard("ログインの件");
  await user.click(await row("add-renovate 作業中"));
  expect(await composerValue("aurora")).toBe("");
  await composerFocused("aurora");
  await user.keyboard("renovate の件");

  await user.click(await row("fix-warden-login 対応待ち"));
  expect(await composerValue("warden-tf")).toBe("ログインの件");
  await user.click(await row("add-renovate 作業中"));
  expect(await composerValue("aurora")).toBe("renovate の件");
});

test("送信の返事を待つあいだに別の会話へ移っても、空になるのは送った会話の書きかけだけ", async () => {
  let sent = () => {};
  const { user } = await start({ send: () => new Promise<void>((resolve) => (sent = resolve)) });
  await user.keyboard("ログインの件{Enter}");
  await user.click(await row("add-renovate 作業中"));
  await composerFocused("aurora");
  // 送った文と同じでも、ほかの会話のものは消さない
  await user.keyboard("ログインの件");

  await act(async () => sent());

  expect(await composerValue("aurora")).toBe("ログインの件");
  await user.click(await row("fix-warden-login 対応待ち"));
  expect(await composerValue("warden-tf")).toBe("");
});

test("送信の返事を待つあいだに別の会話へ移って戻っても、同じ文を 2 回は送れない", async () => {
  const send = vi.fn(pending);
  const { user } = await start({ send });
  await user.keyboard("ログインの件{Enter}");
  await user.click(await row("add-renovate 作業中"));
  await user.click(await row("fix-warden-login 対応待ち"));
  await composerFocused("warden-tf");
  await user.keyboard("{Enter}");

  expect(button("送信")).toHaveProperty("disabled", true);
  expect(send).toHaveBeenCalledTimes(1);
});

test("ツリーの取り直しに失敗しても、会話と書きかけの文は残る", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let broken = false;
  const { user, queryClient } = await start({ tree: () => (broken ? failing() : Promise.resolve(sampleTree)) });
  await user.keyboard("書きかけ");
  broken = true;
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  // 失敗が画面に届くのは少し後
  await advance(50);

  expect(queryClient.getQueryState(["tree"])?.status).toBe("error");
  expect(await composerValue("warden-tf")).toBe("書きかけ");
});

test("タスクの無いワークスペースでは、作り方を案内し、右のパネルのボタンは出さない", async () => {
  renderWithApi(<Shell />, {
    api: fakeApi({
      tree: async () => [
        {
          name: "blog",
          title: "blog",
          dir: "/Users/me/dev/workspaces/blog",
          repos: [],
          specReview: true,
          sandbox: true,
          groups: [],
          tasks: [],
          archivedTasks: [],
        },
      ],
    }),
  });
  expect(await screen.findByText("blog で何を進めますか?")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "右のパネル" })).toBeNull();
});

test("ダイアログやタスクのメニューを開いているあいだ、ショートカットは効かない", async () => {
  const { user } = await start();
  const pressAll = () => user.keyboard("{Meta>}2{/Meta}{Meta>}o{/Meta}{Meta>}{Shift>}S{/Shift}{/Meta}");
  // ダイアログの後ろは読み上げから外れるので、hidden も含めて探す
  const unchanged = () => {
    expect(screen.getByRole("button", { name: "home-lab", current: "location", hidden: true })).toBeTruthy();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
  };

  await user.click(button("設定"));
  await screen.findByRole("spinbutton");
  await pressAll();
  unchanged();
  await user.keyboard("{Escape}");
  await noDialog();

  await user.click(button("コールバックを揃える のメニュー"));
  await pressAll();
  unchanged();
  await user.keyboard("{Escape}");
  await noDialog();

  await user.keyboard("{Meta>}2{/Meta}");
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
});

// 一覧を閉じて、見出しの左のアイコンのメニューを開く
async function openSwitcher(user: User) {
  if (screen.queryByRole("navigation")) await user.click(button("サイドバー"));
  await user.click(await switcher("home-lab"));
  return screen.findByRole("dialog", { name: "ワークスペース" });
}

test.each([
  ["絞り込む欄が無い", sampleTree],
  ["絞り込む欄にフォーカスがある", sampleManyWorkspaces],
])("ワークスペースのメニューを開いているあいだも、⌘2 で移ってメニューを閉じる(%s)", async (_, tree) => {
  const { user } = await start({ tree: async () => tree });
  const field = within(await openSwitcher(user)).queryByRole("textbox", { name: "絞り込み" });
  if (field) expect(document.activeElement).toBe(field);
  await user.keyboard("{Meta>}2{/Meta}");

  await noDialog();
  expect(await switcher("task-mgmt")).toBeTruthy();
  await composerFocused("harbor");
});

test("ワークスペースのメニューは、見ているワークスペースの番号でも閉じ、フォーカスはメニューを出すボタンに戻る", async () => {
  const { user } = await start();
  await openSwitcher(user);
  await user.keyboard("{Meta>}1{/Meta}");
  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("ワークスペース home-lab")));
});

test("ワークスペースのメニューを開いているあいだ、⌘⇧S は効かず、⌘O はメニューを閉じて検索を出す", async () => {
  const { user } = await start();
  const menu = await openSwitcher(user);
  await user.keyboard("{Meta>}{Shift>}S{/Shift}{/Meta}");
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(menu.contains(document.activeElement)).toBe(true);

  await user.keyboard("{Meta>}o{/Meta}");
  await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  expect(screen.queryByRole("dialog", { name: "ワークスペース" })).toBeNull();
  await user.keyboard("{Escape}");
  await noDialog();
  await waitFor(() => expect(document.activeElement).toBe(button("ワークスペース home-lab")));
});

test.each([[{ isComposing: true }], [{ keyCode: 229 }]])("変換中(%o)の ⌘2 では移らない", async (composing) => {
  const { user } = await start({ tree: async () => sampleManyWorkspaces });
  const field = within(await openSwitcher(user)).getByRole("textbox", { name: "絞り込み" });
  fireEvent.keyDown(field, { key: "2", metaKey: true, ...composing });

  expect(await switcher("home-lab")).toBeTruthy();
  expect(field.isConnected).toBe(true);
});

// macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。userEvent.click は当ててしまうので fireEvent で押す
test.each([
  ["設定", "設定", sampleTree],
  ["新しいタスク", "新しいタスク", sampleTree],
  ["新しいタスク", "新しいワークスペース", []],
  ["ワークスペースを作成", "新しいワークスペース", []],
])(
  "押してもフォーカスが当たらない環境でも、「%s」から開いた「%s」を閉じると、フォーカスが元のボタンに戻る",
  async (name, dialogName, tree) => {
    const user = userEvent.setup();
    renderWithApi(<Shell />, { api: fakeApi({ tree: async () => tree }) });
    await (tree.length > 0 ? composerFocused("warden-tf") : screen.findByText("ワークスペースを作成しましょう"));
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(button(name));
    await screen.findByRole("dialog", { name: dialogName });
    await user.keyboard("{Escape}");

    await noDialog();
    await waitFor(() => expect(document.activeElement).toBe(button(name)));
  },
);

test("開いているメニューが行ごと消えても、ショートカットはまた効く", async () => {
  const { user, queryClient } = await start();
  await user.click(button("add-renovate のメニュー"));
  expect(screen.getByRole("dialog", { name: "add-renovate" })).toBeTruthy();
  const tasks = sampleTree[0].tasks.filter((t) => t.title !== "add-renovate");
  act(() => queryClient.setQueryData(["tree"], [{ ...sampleTree[0], tasks }, sampleTree[1]]));
  await noDialog();

  await user.keyboard("{Meta>}2{/Meta}");
  expect(await currentWorkspace("task-mgmt")).toBeTruthy();
});

test.each([
  ["読み込み中", pending, false],
  ["読み込み失敗", failing, true],
])("ツリーが%sのとき、空の案内を出さず、鉛筆は押せず、設定は押せる", async (_, tree, failed) => {
  renderWithApi(<Shell />, { api: fakeApi({ tree }) });

  // 失敗なら、カードに失敗の表示が出るのを待ってから確かめる
  if (failed) expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("ワークスペースを作成しましょう")).toBeNull();
  expect(screen.queryByText("まだありません")).toBeNull();
  expect(button("新しいタスク")).toHaveProperty("disabled", true);
  expect(button("設定")).toHaveProperty("disabled", false);
});

test("全画面でも開閉のボタンの位置は変わらず、帯が出ているあいだは画面全体がその分だけ下がる", async () => {
  let emit: (change: Partial<WindowFrame>) => void = () => {};
  renderWithApi(<Shell />, {
    windowFrame: (onChange) => {
      emit = onChange;
      return () => {};
    },
  });
  await composerFocused("warden-tf");
  const lead = () => button("サイドバー").parentElement?.style.left;
  const root = screen.getByRole("main").parentElement as HTMLElement;
  expect(lead()).toBe("98px");

  act(() => emit({ fullscreen: true }));
  expect(lead()).toBe("98px");
  act(() => emit({ covered: 60 }));
  expect(root.style.marginTop).toBe("60px");
  expect(root.style.height).toBe("calc(100% - 60px)");

  // 帯を出したまま全画面を抜けると、0 が届かないことがある
  act(() => emit({ fullscreen: false }));
  expect(root.style.marginTop).toBe("0px");
});

// 偽の ConnectAgentEvents。emit で購読者にイベントを流す
function fakeEvents() {
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((l) => l(e)));
  return { events, emit };
}

// 起動して先頭の会話(warden-tf)が開くのを待ち、通知を押せるようにする
async function startWithEvents(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const scroll = stubScroll();
  const { events, emit } = fakeEvents();
  const result = renderWithApi(<Shell />, { api: fakeApi(overrides), events });
  await composerFocused("warden-tf");
  const open = (task: TaskView, agent: AgentView, requestId = "req_01") =>
    emit({ type: "open", taskId: task.id, agentId: agent.id, requestId });
  return { user, emit, open, ...scroll, ...result };
}

const soloOther = sampleTree[1].tasks[0];

test("出している会話が変わるたびに、見ている会話を伝える。ツリーの取り直しでは伝え直さない", async () => {
  const setViewing = vi.fn<Api["setViewing"]>(async () => {});
  const tree = vi.fn(async () => sampleTree);
  const { user, emit } = await startWithEvents({ setViewing, tree });
  expect(setViewing.mock.calls).toEqual([[""], [sampleAgent.id]]);

  emit({ type: "status", agentId: sampleAgent.id, status: "working" });
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(setViewing).toHaveBeenCalledTimes(2);

  await user.keyboard("{Meta>}2{/Meta}");
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(soloOther.agents[0].id));
});

test("見ていたタスクを閉じると、代わりに出た会話を見ていると伝える", async () => {
  const setViewing = vi.fn<Api["setViewing"]>(async () => {});
  const { user } = await start({ ...closing(), setViewing });
  await user.click(button("タスクのメニュー"));
  await user.click(button("タスクを削除"));
  await confirmClose(user, "タスクを削除", "タスクを削除");

  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(sampleLead.id));
});

test("見ている会話を伝えられなくても、何も出さずに会話を開く", async () => {
  await start({ setViewing: failing });
  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
  expect(screen.queryByText("予期しないエラーが起きました")).toBeNull();
});

// 一覧も行まで送るので、会話の中で送った分だけを数える
const conversationScrolls = (scrollIntoView: { mock: { contexts: unknown[] } }) =>
  scrollIntoView.mock.contexts.filter((el) => (el as Element).closest("main"));

test("通知から開くと、別のワークスペースの会話に変わり、確認に移ったフォーカスは入力欄に奪われない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { open, scrollIntoView } = await startWithEvents();

  // 入力欄がフォーカスを取る(80ms 後)前に確認が出るよう、ここからは時計を自分で進めるときだけ進める。
  // findBy と waitFor は止まるので使わない
  vi.setTimerTickMode("manual");
  open(soloOther, soloOther.agents[0]);
  await advance(10);

  expect(screen.getByRole("heading", { level: 1, name: "feat/login" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "task-mgmt", current: "location" })).toBeTruthy();
  // 通知の確認(req_01)の枠
  const card = screen.getByText("Bash git push origin fix-warden-login").closest<HTMLElement>('[tabindex="-1"]');
  expect(card).toBeTruthy();
  expect(document.activeElement).toBe(card);
  expect(conversationScrolls(scrollIntoView)).toEqual([card]);
  // 会話を開いたときに入力欄がフォーカスを取る時間が過ぎても奪われない
  await advance(120);
  expect(document.activeElement).toBe(card);
});

test("増えたばかりでツリーに無いエージェントの通知は、ツリーに出てから開く", async () => {
  let tree = sampleTree.map((w) => ({ ...w, tasks: w.tasks.filter((t) => t.id !== sampleTeamTask.id) }));
  const { open, queryClient } = await startWithEvents({ tree: async () => tree });
  open(sampleTeamTask, sampleTeamAgent);
  expect(await heading("fix-warden-login")).toBeTruthy();

  tree = sampleTree;
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));

  expect(await screen.findByText("リード ⇄ aurora")).toBeTruthy();
});

test("確認が出ないまま自分で会話を選び直したら、通知の指定は捨てる", async () => {
  const { user, open, queryClient, scrollIntoView, scrollTops } = await startWithEvents();
  // 時系列に無い確認を指す通知
  open(soloOther, soloOther.agents[0], "req_none");
  expect(await heading("feat/login")).toBeTruthy();
  const before = scrollTops.length;

  await user.click(await row("home-lab"));
  expect(await heading("fix-warden-login")).toBeTruthy();
  await waitFor(() => expect(scrollTops.length).toBeGreaterThan(before));

  // ツリーを取り直しても、通知の会話へ引き戻されない
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  expect(await heading("fix-warden-login")).toBeTruthy();
  expect(conversationScrolls(scrollIntoView)).toEqual([]);
});

test("タスクを閉じる確認の間に通知から別の会話を開いたら、閉じ終えてもその会話を出したままにする", async () => {
  const { user, open } = await startWithEvents(closing());
  await user.click(button("タスクのメニュー"));
  await user.click(button("タスクを削除"));
  await screen.findByRole("dialog", { name: "タスクを削除" });
  open(soloOther, soloOther.agents[0]);
  await confirmClose(user, "タスクを削除", "タスクを削除");

  expect(await heading("feat/login")).toBeTruthy();
});

test("ワークスペースを閉じる確認の間に通知から別の会話を開いたら、閉じ終えてもその会話を出したままにする", async () => {
  // 閉じたあとの先頭(blog)と、通知の会話のワークスペース(task-mgmt)を別にする
  const blogTask = { ...soloOther, id: "00000000-0000-4000-8000-000000000198", workspace: "blog", title: "blog-task" };
  let tree: WorkspaceView[] = [
    sampleTree[0],
    {
      name: "blog",
      title: "blog",
      dir: "/Users/me/dev/workspaces/blog",
      repos: [],
      specReview: true,
      sandbox: true,
      groups: [],
      tasks: [blogTask],
      archivedTasks: [],
    },
    sampleTree[1],
  ];
  const { user, open } = await startWithEvents({
    tree: async () => tree,
    closeWorkspace: async (name) => {
      tree = tree.filter((w) => w.name !== name);
      return { dirKept: false, dir: "" };
    },
  });
  await user.click(button("home-lab のメニュー"));
  await user.click(button("home-lab を削除"));
  await screen.findByRole("dialog", { name: "home-lab を削除しますか?" });
  open(soloOther, soloOther.agents[0]);
  await confirmClose(user, "home-lab を削除しますか?", "ワークスペースを削除");

  expect(await heading("feat/login")).toBeTruthy();
});

test("名前を変えている途中に通知から別のタスクへ移ると、変えずに終わり、戻っても欄は出ない", async () => {
  const renameTask = vi.fn(async () => {});
  const { user, open } = await startWithEvents({ renameTask });
  await user.click(button("タスクのメニュー"));
  await user.click(button("名前を変更"));
  await screen.findByRole("textbox", { name: "タスク名" });
  await user.keyboard("書きかけ");
  open(soloOther, soloOther.agents[0]);
  expect(await heading("feat/login")).toBeTruthy();
  await user.keyboard("{Meta>}1{/Meta}");

  expect(await heading("fix-warden-login")).toBeTruthy();
  expect(renameTask).not.toHaveBeenCalled();
});

test("「新しいタスク」に入力している間に通知から開いても、作る先は変わらず、入力を続けられる", async () => {
  const createTask = vi.fn(async () => soloOther);
  const { user, open, scrollIntoView } = await startWithEvents({ createTask });
  await user.click(button("新しいタスク"));
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
  await user.type(within(dialog).getByRole("textbox", { name: "リポジトリ" }), "tsumugi{Enter}");
  const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "タスク名" });
  await user.type(name, "add-");

  open(soloOther, soloOther.agents[0]);
  await waitFor(() => expect(conversationScrolls(scrollIntoView)).toHaveLength(1));
  await user.keyboard("login");

  // 入力がまるごと選ばれると、続きを打ったときに消えてしまう
  expect(name.value).toBe("add-login");
  expect(screen.getByRole("dialog", { name: "新しいタスク" })).toBe(dialog);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ workspace: "home-lab", name: "add-login" }));

  // 開き直すと、今のワークスペースに作る
  await noDialog();
  await user.click(button("新しいタスク"));
  const again = await screen.findByRole("dialog", { name: "新しいタスク" });
  expect(within(again).getByRole("combobox", { name: "ワークスペース" })).toHaveProperty("value", "task-mgmt");
});

type User = ReturnType<typeof userEvent.setup>;
const pick = async (user: User, menu: string, item: string) => {
  await user.click(button(menu));
  await user.click(button(item));
};

test.each<[string, (user: User) => Promise<void>]>([
  ["新しいタスク", (user) => user.click(button("新しいタスク"))],
  ["新しいワークスペース", (user) => user.click(button("新しいワークスペース"))],
  ["設定", (user) => user.click(button("設定"))],
  ["タスクを削除", (user) => pick(user, "タスクのメニュー", "タスクを削除")],
  ["home-lab を削除しますか?", (user) => pick(user, "home-lab のメニュー", "home-lab を削除")],
  ["ワークスペース", (user) => pick(user, "サイドバー", "ワークスペース home-lab")],
])("「%s」を開いている間は、通知から開いてもフォーカスを外へ出さず、閉じない", async (title, openDialog) => {
  const { user, open, scrollIntoView } = await startWithEvents();
  await openDialog(user);
  const dialog = await screen.findByRole("dialog", { name: title });

  // 外へ出かけたフォーカスはダイアログがすぐ引き戻すので、移ろうとした先をすべて見る
  const outside: EventTarget[] = [];
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && !dialog.contains(e.relatedTarget)) outside.push(e.relatedTarget);
  };
  document.addEventListener("focusout", onFocusOut);
  onTestFinished(() => document.removeEventListener("focusout", onFocusOut));

  open(soloOther, soloOther.agents[0]);
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

  expect(outside).toEqual([]);
  expect(screen.getByRole("dialog", { name: title })).toBe(dialog);
});

test("設定に変更を残したまま通知から開くと、設定と入力はそのままで、後ろの会話だけが替わる", async () => {
  const setViewing = vi.fn<Api["setViewing"]>(async () => {});
  const { user, open } = await startWithEvents({ setViewing });
  await user.click(button("設定"));
  const frame = settings();
  const field = await screen.findByRole("spinbutton");
  fireEvent.change(field, { target: { value: "23" } });
  // 後ろに見えている会話は、見ている扱いのまま
  expect(setViewing).toHaveBeenLastCalledWith(sampleAgent.id);

  open(soloOther, soloOther.agents[0]);
  // 裏の画面なので hidden で引く
  expect(await screen.findByRole("heading", { level: 1, name: "feat/login", hidden: true })).toBeTruthy();
  await waitFor(() => expect(setViewing).toHaveBeenLastCalledWith(soloOther.agents[0].id));
  expect(screen.getAllByRole("dialog")).toEqual([frame]);
  expect(field.isConnected).toBe(true);
  expect(field).toHaveProperty("value", "23");
});

function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}

// ワークスペースの設定のページを開いて、項目を押す
const pickSetting = async (user: User, item: string) => {
  await pick(user, "home-lab のメニュー", "ワークスペースの設定");
  await user.click(within(settings()).getByRole("button", { name: item }));
};

test("spec の承認を切り替えると、ツリーを取り直して設定の表示が変わる", async () => {
  let tree: WorkspaceView[] = sampleTree;
  const setSpecReview = vi.fn(async (name: string, on: boolean) => {
    tree = tree.map((w) => (w.name === name ? { ...w, specReview: on } : w));
  });
  const { user } = await start({ tree: async () => tree, setSpecReview });
  await pickSetting(user, "spec の承認: オン");
  await waitFor(() => expect(setSpecReview).toHaveBeenCalledWith("home-lab", false));
  expect(await screen.findByRole("button", { name: "spec の承認: オフ" })).toBeTruthy();
});

test("サンドボックスを切り替えると、ツリーを取り直して設定の表示が変わる", async () => {
  let tree: WorkspaceView[] = sampleTree;
  const setSandbox = vi.fn(async (name: string, on: boolean) => {
    tree = tree.map((w) => (w.name === name ? { ...w, sandbox: on } : w));
  });
  const { user } = await start({ tree: async () => tree, setSandbox });
  await pickSetting(user, "サンドボックス: オン");
  await waitFor(() => expect(setSandbox).toHaveBeenCalledWith("home-lab", false));
  expect(await screen.findByRole("button", { name: "サンドボックス: オフ" })).toBeTruthy();
});

test.each<[string, string, Partial<Api>]>([
  ["サンドボックス: オン", "setSandbox", { setSandbox: failing }],
  ["spec の承認: オン", "setSpecReview", { setSpecReview: failing }],
  ["方針を開く", "openPolicy", { openPolicy: failing }],
])("「%s」が失敗したら、知らせに出す(%s)", async (item, _, overrides) => {
  onTestFinished(() => act(clearNotice));
  const user = userEvent.setup();
  renderWithApi(
    <>
      <Shell />
      <NoticeProbe />
    </>,
    { api: fakeApi(overrides) },
  );
  await composerFocused("warden-tf");
  await pickSetting(user, item);
  await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("予期しないエラーが起きました"));
});

test("「方針を編集」で、選んでいるワークスペースの方針をアプリの中で編集し、閉じるとフォーカスを戻す", async () => {
  const policy = vi.fn(async () => ({ text: "今の方針", exists: true }));
  const { user } = await start({ policy });
  await pick(user, "home-lab のメニュー", "方針を編集");
  const field = await screen.findByRole("textbox", { name: "tsumugi.md" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(policy).toHaveBeenCalledWith("home-lab");

  await user.click(button("キャンセル"));
  await noDialog();
  expect(document.activeElement).toBe(button("home-lab のメニュー"));
});

// sampleTeamTask のメンバー全員を同じ状態にしたツリー。先頭のタスク(fix-warden-login)はそのまま
const teamTree = (status: AgentStatus): WorkspaceView[] => [
  {
    ...sampleTree[0],
    tasks: [sampleTask, { ...sampleTeamTask, agents: sampleTeamTask.agents.map((a) => ({ ...a, status })) }],
  },
];

test("見ていないあいだに終わったタスクは完了になり、会話を開くと消える", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let tree = teamTree("working");
  const { user, queryClient } = await start({ tree: async () => tree });
  await row("コールバックを揃える 作業中");

  tree = teamTree("idle");
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  await user.click(await row("コールバックを揃える 完了"));
  expect(await row("コールバックを揃える 待機中")).toBeTruthy();
});

test("会話を開いていても、窓が後ろにあるあいだに終わったら完了になり、前面に戻ると消える", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let tree = teamTree("working");
  const { user, queryClient } = await start({ tree: async () => tree });
  await user.click(await row("コールバックを揃える 作業中"));

  hasFocus.mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("blur")));
  tree = teamTree("idle");
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  expect(await row("コールバックを揃える 完了")).toBeTruthy();

  hasFocus.mockReturnValue(true);
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(await row("コールバックを揃える 待機中")).toBeTruthy();
});

test("エージェントの会話を見ているあいだに終わったタスクは、リードの会話を開くまで完了のまま", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let tree = teamTree("working");
  const { user, queryClient } = await start({ tree: async () => tree });
  await user.click(await row("コールバックを揃える 作業中"));
  await user.click(await row("aurora 作業中"));

  tree = teamTree("idle");
  await act(() => queryClient.invalidateQueries({ queryKey: ["tree"] }));
  await user.click(await row("コールバックを揃える 完了"));
  expect(await row("コールバックを揃える 待機中")).toBeTruthy();
});

// アーカイブと戻すを、ツリーに映す Api
function archiving(from: WorkspaceView[] = sampleTree): Partial<Api> {
  let tree = from;
  const move = (id: string, archived: boolean) => {
    tree = tree.map((w) => {
      const all = [...w.tasks, ...w.archivedTasks];
      const isArchived = (t: TaskView) => (t.id === id ? archived : w.archivedTasks.includes(t));
      return { ...w, tasks: all.filter((t) => !isArchived(t)), archivedTasks: all.filter(isArchived) };
    });
  };
  return {
    tree: async () => tree,
    archiveTask: vi.fn(async (id: string) => move(id, true)),
    restoreTask: vi.fn(async (id: string) => move(id, false)),
  };
}

test("手の空いたタスクは確かめずにアーカイブし、サイドバーから戻せる", async () => {
  const idle: TaskView = { ...sampleTask, agents: sampleTask.agents.map((a) => ({ ...a, status: "idle" })) };
  const { user } = await start(archiving([{ ...sampleTree[0], tasks: [idle, sampleTeamTask] }]));
  await pick(user, "タスクのメニュー", "アーカイブ");

  expect(await heading("コールバックを揃える")).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "アーカイブ済み 1" }));
  await user.click(button("fix-warden-login を戻す"));
  expect(await row(/^fix-warden-login 待機中/)).toBeTruthy();
});

test("動いているタスクは、止まることを確かめてからアーカイブする", async () => {
  const api = archiving();
  const { user } = await start(api);
  await pick(user, "タスクのメニュー", "アーカイブ");

  const dialog = await screen.findByRole("dialog", { name: "タスクをアーカイブ" });
  expect(api.archiveTask).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "アーカイブ" }));

  await waitFor(() => expect(api.archiveTask).toHaveBeenCalledWith(sampleTask.id));
  expect(await heading("コールバックを揃える")).toBeTruthy();
});

// エージェントのクローズと再開を、ツリーに映す Api
function closingAgents(): Partial<Api> {
  let tree = sampleTree;
  const set = (id: string, closed: boolean) => {
    tree = tree.map((w) => ({
      ...w,
      tasks: w.tasks.map((t) => ({
        ...t,
        agents: t.agents.map((a) => (a.id === id ? { ...a, status: "stopped" as const, closed } : a)),
      })),
    }));
  };
  return {
    tree: async () => tree,
    closeAgent: vi.fn(async (id: string) => set(id, true)),
    reopenAgent: vi.fn(async (id: string) => set(id, false)),
    deleteAgents: vi.fn(async (ids: string[]) => {
      tree = tree.map((w) => ({
        ...w,
        tasks: w.tasks.map((t) => ({ ...t, agents: t.agents.filter((a) => !ids.includes(a.id)) })),
      }));
      return [];
    }),
  };
}

test("手の空いたエージェントは確かめずにクローズし、会話から再開できる", async () => {
  const { user } = await start(closingAgents());
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  await user.click(await row("warden-tf 待機中"));
  await pick(user, "warden-tf のメニュー", "エージェントをクローズ");

  expect(await screen.findByText("クローズ済みのエージェントです")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /^あなたとして/ })).toBeNull();
  await user.click(button("エージェントを再開"));
  expect(await screen.findByRole("textbox", { name: "あなたとして warden-tf に送信" })).toBeTruthy();
});

test("動いているエージェントは、止まることを確かめてからクローズする", async () => {
  const api = closingAgents();
  const { user } = await start(api);
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  await pick(user, "aurora のメニュー", "エージェントをクローズ");

  const dialog = await screen.findByRole("dialog", { name: "エージェントをクローズ" });
  expect(api.closeAgent).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "クローズ" }));
  expect(await row("クローズ済み 1")).toBeTruthy();
});

test("会話を見ているクローズ済みのエージェントを削除すると、一覧から消えてリードの会話に戻る", async () => {
  const { user } = await start(closingAgents());
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  await user.click(await row("warden-tf 待機中"));
  await pick(user, "warden-tf のメニュー", "エージェントをクローズ");
  await screen.findByText("クローズ済みのエージェントです");
  await user.click(await row("クローズ済み 1"));
  await pick(user, "warden-tf のメニュー", "エージェントを削除");

  const dialog = await screen.findByRole("dialog", { name: "エージェントを削除" });
  await user.click(await within(dialog).findByRole("button", { name: "削除" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("クローズ済み 1")).toBeNull();
  expect(screen.queryByText("クローズ済みのエージェントです")).toBeNull();
  expect(await screen.findByRole("textbox", { name: /^あなたとして/ })).toBeTruthy();
});

test("アーカイブ済みのタスクを削除できる", async () => {
  const discardTask = vi.fn(async () => {});
  const { user } = await start({
    tree: async () => [{ ...sampleTree[0], archivedTasks: [soloOther] }],
    checkClose: async () => sampleBlockers,
    discardTask,
  });
  await user.click(button("アーカイブ済み 1"));
  await user.click(button(`${soloOther.title} を削除`));
  const dialog = await screen.findByRole("dialog", { name: "タスクを削除" });
  await user.click(await within(dialog).findByRole("button", { name: "破棄して削除" }));
  expect(discardTask).toHaveBeenCalledWith(soloOther.id);
});

test("アーカイブに失敗したら、通知で知らせる", async () => {
  clearNotice();
  const user = userEvent.setup();
  const idle: TaskView = { ...sampleTask, agents: sampleTask.agents.map((a) => ({ ...a, status: "idle" })) };
  renderWithApi(
    <>
      <Shell />
      <NoticeProbe />
    </>,
    { api: fakeApi({ tree: async () => [{ ...sampleTree[0], tasks: [idle] }], archiveTask: failing }) },
  );
  await composerFocused("warden-tf");
  await pick(user, "タスクのメニュー", "アーカイブ");
  await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("予期しないエラーが起きました"));
});

test("ワークスペースの名前を変えると、画面の名前が替わり、見ているタスクはそのまま", async () => {
  let tree: WorkspaceView[] = sampleTree;
  const renameWorkspace = vi.fn(async (name: string, title: string) => {
    tree = tree.map((w) => (w.name === name ? { ...w, title } : w));
  });
  const { user } = await start({ tree: async () => tree, renameWorkspace });
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  expect(await heading("コールバックを揃える")).toBeTruthy();

  await pick(user, "home-lab のメニュー", "名前を変更");
  const field = await screen.findByRole("textbox", { name: "名前" });
  // ダイアログを開いているあいだは、ショートカットで移らない
  await user.keyboard("{Meta>}2{/Meta}");
  await user.clear(field);
  await user.type(field, "自宅{Enter}");
  await noDialog();

  expect(renameWorkspace.mock.calls).toEqual([["home-lab", "自宅"]]);
  expect(await currentWorkspace("自宅")).toBeTruthy();
  expect(await heading("コールバックを揃える")).toBeTruthy();
  await user.click(button("対応待ち 2 件"));
  expect((await screen.findAllByText(/^自宅 \/ /)).length).toBeGreaterThan(0);
});

// 狭い窓にして、重ねた一覧を開く
async function startPeek(overrides: Partial<Api> = {}) {
  onTestFinished(() => void (window.innerWidth = 1280));
  const result = await start(overrides);
  resize(800);
  await result.user.click(button("サイドバー"));
  return result;
}
const list = () => screen.queryByRole("navigation");

test("重ねた一覧から「名前を変更」を選ぶと、一覧を閉じて見出しの欄を出す", async () => {
  const { user } = await startPeek();
  await user.click(button("add-renovate のメニュー"));
  await user.click(button("名前を変更"));
  await waitFor(() => expect(list()).toBeNull());
  await waitFor(() => expect(document.activeElement?.matches("main input")).toBe(true));
});

test("重ねた一覧で今開いている会話を選ぶと、入力欄にフォーカスが移る", async () => {
  const { user } = await startPeek();
  await user.click(await row(/^fix-warden-login 対応待ち/));
  expect(list()).toBeNull();
  await composerFocused("warden-tf");
});

test("重ねた一覧は、タスクを作ったあとに閉じる", async () => {
  const { user } = await startPeek({ createTask: async () => sampleTask });
  await user.click(button("新しいタスク"));
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
  await user.type(within(dialog).getByRole("textbox", { name: "タスク名" }), "x");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  await noDialog();
  expect(list()).toBeNull();
});

test("重ねた一覧は ⌘2 で移ると閉じ、中にあったフォーカスは入力欄へ移る", async () => {
  const { user } = await startPeek();
  act(() => button("home-lab の開閉").focus());
  await press(user, "{Meta>}2{/Meta}");
  expect(await heading("feat/login")).toBeTruthy();
  expect(list()).toBeNull();
  await waitFor(() => expect(document.activeElement?.matches("main textarea")).toBe(true));
});

test("重ねた右のパネルで会話を選ぶと、パネルを閉じる", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  resize(1100);
  await user.click(button("右のパネル"));
  await user.click(within(panel() as HTMLElement).getByRole("button", { name: /aurora/ }));
  expect(panel()).toBeNull();
});

test("開いたままのワークスペースのメニューは、一覧が出たら閉じ、また狭めても開かない", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  resize(800);
  await user.click(await switcher("home-lab"));
  expect(screen.getByRole("dialog", { name: "ワークスペース" })).toBeTruthy();
  resize(1280);
  await noDialog();
  resize(800);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("一覧や右のパネルの中のフォーカスは、窓を狭めて隠れると開閉のボタンへ移る", async () => {
  onTestFinished(() => void (window.innerWidth = 1280));
  const { user } = await start();
  await user.click(await row(/^コールバックを揃える 対応待ち/));
  await composerFocused("リード");
  act(() =>
    within(panel() as HTMLElement)
      .getByRole("button", { name: /aurora/ })
      .focus(),
  );
  resize(1100);
  expect(document.activeElement).toBe(button("右のパネル"));
  act(() => button("home-lab の開閉").focus());
  resize(800);
  expect(document.activeElement).toBe(button("サイドバー"));
});

test("タスクを別のグループへ移すと、移った先の行にフォーカスが戻る", async () => {
  const groups = [{ id: "g1", title: "通知" }];
  let tree: WorkspaceView[] = [{ ...sampleTree[0], groups, tasks: [{ ...sampleTask, groupId: "" }] }];
  const moveTask = async (_: string, groupId: string) => {
    tree = [{ ...tree[0], tasks: [{ ...tree[0].tasks[0], groupId }] }];
  };
  const { user } = await start({ tree: async () => tree, moveTask });
  await user.click(button("通知"));
  await user.click(button("fix-warden-login のメニュー"));
  await user.click(button("グループへ移動"));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "通知" }));
  await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe(`task:${sampleTask.id}`));
  expect(button("通知").getAttribute("aria-expanded")).toBe("true");
});
