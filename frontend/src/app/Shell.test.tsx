import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { failing, fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { stubScroll } from "../testing/stubScroll";
import { sampleAgent, samplePromotedTask, sampleTask, sampleTree } from "../testing/samples";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { Shell } from "./Shell";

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

test("ツリーでエージェントを選ぶと会話が出る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  // 選ぶ前は会話を出さない
  expect(await screen.findByText("タスクかエージェントを選んでください")).toBeTruthy();

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));

  expect(await screen.findByRole("heading", { name: "あなた ⇄ zitadel-tf" })).toBeTruthy();
  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" })).toBeTruthy();
});

test("設定を開いて Escape で閉じると、フォーカスが歯車に戻る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);
  const gear = screen.getByRole("button", { name: "設定" });

  await user.click(gear);
  // 読み込み中から読み込み後に変わっても、同じダイアログのまま
  expect(await screen.findByRole("textbox", { name: "ターミナルを開くコマンド" })).toBeTruthy();
  await user.keyboard("{Escape}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(gear);
});

test("左端の列のワークスペースのボタンでツリーを閉じ、もう一度押すと開く。上の帯には開閉のボタンを置かない", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  const menu = screen.getByRole("navigation", { name: "メニュー" });
  const toggle = within(menu).getByRole("button", { name: "ワークスペース" });
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByRole("button", { name: /新しいタスク/ })).toBeTruthy();
  expect(within(screen.getByRole("banner")).queryByRole("button", { name: "ワークスペース" })).toBeNull();

  await user.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("button", { name: /新しいタスク/ })).toBeNull();

  await user.click(toggle);
  expect(await screen.findByRole("button", { name: /新しいタスク/ })).toBeTruthy();
});

test("ツリーの「エージェントを追加」から昇格すると、オーケストレーターの会話を開く", async () => {
  const user = userEvent.setup();
  // 昇格したあとは、ツリーを取り直すとオーケストレーターのいるタスクになる
  let promoted = false;
  const tree = async () =>
    promoted
      ? sampleTree.map((w) => ({ ...w, tasks: w.tasks.map((t) => (t.id === sampleTask.id ? samplePromotedTask : t)) }))
      : sampleTree;
  const promoteTask = async () => {
    promoted = true;
    return { task: samplePromotedTask, warning: "" };
  };
  renderWithApi(<Shell />, { api: fakeApi({ tree, promoteTask }) });

  const row = (await screen.findByRole("button", { name: sampleTask.name })).closest("li");
  if (!row) throw new Error("タスクの li がありません");
  await user.click(within(row).getByRole("button", { name: "エージェントを追加" }));
  const dialog = await screen.findByRole("dialog", { name: "エージェントを追加" });
  await within(dialog).findByRole("checkbox", { name: "github.com/kukv/br-cluster" });
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  expect(await screen.findByRole("heading", { name: "あなた ⇄ オーケストレーター" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  // 押した「＋」はソロでなくなって消えたので、フォーカスはオーケストレーターへの入力欄に置く
  const composer = screen.getByRole("textbox", { name: "あなたとして オーケストレーター に送る" });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  // ダイアログが閉じたあとの、フォーカスを戻す処理(次のタスク)が終わっても奪われない
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(composer);
});

test("会話を選ぶと見ている会話を伝え、ツリーの取り直しでは伝え直さない", async () => {
  const user = userEvent.setup();
  const setViewing = vi.fn(async () => {});
  const tree = vi.fn(async () => sampleTree);
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { api: fakeApi({ setViewing, tree }), events });

  await waitFor(() => expect(setViewing.mock.calls).toEqual([[""]]));
  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));
  await waitFor(() => expect(setViewing.mock.calls).toEqual([[""], [sampleAgent.id]]));

  emit({ type: "status", agentId: sampleAgent.id, status: "working" });
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(setViewing).toHaveBeenCalledTimes(2);
});

test("見ていたタスクを閉じると、どの会話も見ていないと伝える", async () => {
  const user = userEvent.setup();
  const setViewing = vi.fn(async () => {});
  // 閉じたあとは、ツリーを取り直すとタスクが消える
  let closed = false;
  const tree = async () =>
    closed ? sampleTree.map((w) => ({ ...w, tasks: w.tasks.filter((t) => t.id !== sampleTask.id) })) : sampleTree;
  const closeTask = async () => {
    closed = true;
  };
  renderWithApi(<Shell />, { api: fakeApi({ setViewing, tree, closeTask }) });

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));
  await user.click(await screen.findByRole("button", { name: "タスクを閉じる" }));
  const dialog = await screen.findByRole("dialog");
  const close = await within(dialog).findByRole("button", { name: "タスクを閉じる" });
  await waitFor(() => expect((close as HTMLButtonElement).disabled).toBe(false));
  await user.click(close);

  await waitFor(() => expect(setViewing.mock.calls).toEqual([[""], [sampleAgent.id], [""]]));
  expect(screen.getByText("タスクかエージェントを選んでください")).toBeTruthy();
});

test("見ている会話を伝えられなくても、何も出さずに会話を開く", async () => {
  const user = userEvent.setup();
  const setViewing = vi.fn(failing);
  renderWithApi(<Shell />, { api: fakeApi({ setViewing }) });

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));

  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
  await waitFor(() => expect(setViewing).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("予期しないエラーが起きました")).toBeNull();
});

test("通知から開くと、ほかの会話を見ていてもその会話に変わる。開いているダイアログは閉じない", async () => {
  const user = userEvent.setup();
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });

  await user.click(await screen.findByRole("button", { name: "br-cluster 作業中" }));
  expect(await screen.findByRole("heading", { name: "あなた ⇄ br-cluster" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "設定" }));
  const dialog = await screen.findByRole("dialog");

  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "r1" });

  // ダイアログの裏は支援技術から隠れるので hidden を指定する
  expect(await screen.findByRole("heading", { name: "あなた ⇄ zitadel-tf", hidden: true })).toBeTruthy();
  expect(screen.getByRole("dialog")).toBe(dialog);
});

test("閉じる確認の間に通知から別の会話を開いたら、閉じ終えてもその会話を出したままにする", async () => {
  const user = userEvent.setup();
  const other = sampleTree.flatMap((w) => w.tasks).find((t) => t.agents[0]?.name === "br-cluster");
  if (!other) throw new Error("br-cluster のタスクがありません");
  let closed = false;
  const tree = async () =>
    closed ? sampleTree.map((w) => ({ ...w, tasks: w.tasks.filter((t) => t.id !== sampleTask.id) })) : sampleTree;
  const closeTask = async () => {
    closed = true;
  };
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { api: fakeApi({ tree, closeTask }), events });

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));
  await user.click(await screen.findByRole("button", { name: "タスクを閉じる" }));
  const dialog = await screen.findByRole("dialog");
  const close = await within(dialog).findByRole("button", { name: "タスクを閉じる" });

  emit({ type: "open", taskId: other.id, agentId: other.agents[0].id, requestId: "r1" });
  await user.click(close);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 閉じ終えた後の処理が終わってから確かめる
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(screen.getByRole("heading", { name: "あなた ⇄ br-cluster" })).toBeTruthy();
});

test("通知から会話を開くと、返事を待っている確認にフォーカスが移る", async () => {
  const { scrollIntoView } = stubScroll();
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });
  await screen.findByRole("button", { name: "zitadel-tf 返事待ち" });

  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_01" });

  const command = await screen.findByText("Bash git push origin fix-zitadel-login");
  await waitFor(() => expect(document.activeElement).toBe(command.closest('[tabindex="-1"]')));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

test("確認が出ないまま自分で会話を選び直したら、通知の指定は捨てる", async () => {
  const user = userEvent.setup();
  const { scrollIntoView, scrollTops } = stubScroll();
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });
  await screen.findByRole("button", { name: "zitadel-tf 返事待ち" });

  // 時系列に無い確認を指す通知。出るまで待つので、いちばん下へは送らない
  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_none" });
  await screen.findByText("push してよいですか?");
  expect(scrollTops).toEqual([]);

  await user.click(screen.getByRole("button", { name: "br-cluster 作業中" }));
  await screen.findByRole("heading", { name: "あなた ⇄ br-cluster" });
  const before = scrollTops.length;
  await user.click(screen.getByRole("button", { name: "zitadel-tf 返事待ち" }));
  await waitFor(() => expect(scrollTops.length).toBeGreaterThan(before));
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test("「新しいタスク」を開いている間に通知から別のワークスペースの会話を開いても、作る先は変わらない。開き直すと今の会話に合わせる", async () => {
  const user = userEvent.setup();
  stubScroll();
  const other = sampleTree[1].tasks[0];
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });
  const checked = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole("radio", { name }).getAttribute("aria-checked");

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));
  await user.click(screen.getByRole("button", { name: /新しいタスク/ }));
  const dialog = await screen.findByRole("dialog", { name: "新しいタスク" });
  await user.click(within(dialog).getByRole("checkbox", { name: "github.com/kukv/br-cluster" }));

  emit({ type: "open", taskId: other.id, agentId: other.agents[0].id, requestId: "req_01" });
  expect(await screen.findByRole("heading", { name: "あなた ⇄ relaydesk", hidden: true })).toBeTruthy();

  expect(checked(dialog, "home-lab")).toBe("true");
  expect(within(dialog).getByRole<HTMLInputElement>("checkbox", { name: "github.com/kukv/br-cluster" }).checked).toBe(true);

  await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
  await user.click(screen.getByRole("button", { name: /新しいタスク/ }));
  expect(checked(await screen.findByRole("dialog", { name: "新しいタスク" }), "task-mgmt")).toBe("true");
});

test("「新しいタスク」に入力している間に通知から開いても、確認まで送るだけで、入力を続けられる", async () => {
  const user = userEvent.setup();
  const { scrollIntoView } = stubScroll();
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });

  await user.click(await screen.findByRole("button", { name: /新しいタスク/ }));
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "タスク名" });
  await user.type(name, "add-");

  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_01" });
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
  await user.keyboard("login");

  // 入力がまるごと選ばれると、続きを打ったときに消えてしまう
  expect(name.value).toBe("add-login");
  expect(screen.getByRole("dialog", { name: "新しいタスク" })).toBeTruthy();
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

test.each([
  { title: "新しいタスク", button: /新しいタスク/ },
  { title: "新しいワークスペース", button: /＋ ワークスペース/ },
  { title: "設定", button: "設定" },
  { title: "タスクを閉じる", button: "タスクを閉じる" },
  { title: "エージェントを追加", button: "エージェントを追加" },
])("「$title」のダイアログを開いている間は、通知から開いてもフォーカスを外へ出さない", async ({ title, button }) => {
  const user = userEvent.setup();
  const { scrollIntoView } = stubScroll();
  const { events, emit } = fakeEvents();
  renderWithApi(<Shell />, { events });
  await user.click(await screen.findByRole("button", { name: "br-cluster 作業中" }));
  await user.click(screen.getAllByRole("button", { name: button })[0]);
  const dialog = await screen.findByRole("dialog", { name: title });

  // 外へ出かけたフォーカスはダイアログがすぐ引き戻すので、移ろうとした先をすべて見る
  const outside: EventTarget[] = [];
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && !dialog.contains(e.relatedTarget)) outside.push(e.relatedTarget);
  };
  document.addEventListener("focusout", onFocusOut);
  onTestFinished(() => document.removeEventListener("focusout", onFocusOut));

  emit({ type: "open", taskId: sampleTask.id, agentId: sampleAgent.id, requestId: "req_01" });
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

  expect(outside).toEqual([]);
  expect(screen.getByRole("dialog", { name: title })).toBe(dialog);
});
