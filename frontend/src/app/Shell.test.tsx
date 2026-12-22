import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { failing, fakeApi, pending } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { sampleBlockers, samplePromotedTask, sampleTask, sampleTree } from "../testing/samples";
import { Shell } from "./Shell";

// 最近開いたワークスペースは localStorage に残るので、テストごとに消す
beforeEach(() => localStorage.clear());

const sidebar = () => screen.getByRole("navigation", { name: "ワークスペースとタスク" });

test("起動すると最初のワークスペースのタスクが並び、アイコンを押すとそのワークスペースのタスクに替わる", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  expect(await within(sidebar()).findByRole("heading", { name: "home-lab" })).toBeTruthy();
  expect(within(sidebar()).getByRole("button", { name: /^fix-zitadel-login/ })).toBeTruthy();
  expect(within(sidebar()).queryByRole("button", { name: /^feat\/login/ })).toBeNull();

  await user.click(within(sidebar()).getByRole("button", { name: "task-mgmt" }));

  expect(await within(sidebar()).findByRole("heading", { name: "task-mgmt" })).toBeTruthy();
  expect(within(sidebar()).getByRole("button", { name: /^feat\/login/ })).toBeTruthy();
  expect(within(sidebar()).queryByRole("button", { name: /^fix-zitadel-login/ })).toBeNull();
});

test("ソロのタスクを押すと会話が出る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  // 選ぶ前は会話を出さない
  expect(await screen.findByText("タスクかエージェントを選んでください")).toBeTruthy();

  await user.click(await within(sidebar()).findByRole("button", { name: /^fix-zitadel-login/ }));

  expect(await screen.findByRole("heading", { name: "fix-zitadel-login" })).toBeTruthy();
  expect(screen.getByText("あなた ⇄ zitadel-tf")).toBeTruthy();
  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" })).toBeTruthy();
});

// サイドバーでソロのタスクを開き、見出しのメニューの項目を押す
async function pickFromMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await within(sidebar()).findByRole("button", { name: /^fix-zitadel-login/ }));
  // 会話を開くと少し後に入力欄へフォーカスが移る。それより速く押し進めると、途中でフォーカスを奪われる
  const composer = await screen.findByRole("textbox", { name: "あなたとして zitadel-tf に送る" });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  await user.click(screen.getByRole("button", { name: "タスクのメニュー" }));
  await user.click(screen.getByRole("button", { name }));
}

const renameField = () => screen.findByRole("textbox", { name: "タスクの名前" });

test("見出しのメニューの「エージェントを追加」から昇格すると、オーケストレーターの会話を開く", async () => {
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

  await pickFromMenu(user, "エージェントを追加");
  const dialog = await screen.findByRole("dialog", { name: "エージェントを追加" });
  await within(dialog).findByRole("textbox", { name: "足すリポジトリ（任意）" });
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  expect(await screen.findByText("あなた ⇄ オーケストレーター")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  // すぐ指示を書けるよう、フォーカスはオーケストレーターへの入力欄に置く
  const composer = screen.getByRole("textbox", { name: "あなたとして オーケストレーター に送る" });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  // ダイアログが閉じたあとの、フォーカスを戻す処理(次のタスク)が終わっても奪われない
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(composer);
});

test("見出しのメニューの「名前を変える」で欄が出てフォーカスが入り、決めた名前が見出しに出る", async () => {
  const user = userEvent.setup();
  let title = sampleTask.title;
  const tree = async () =>
    sampleTree.map((w) => ({ ...w, tasks: w.tasks.map((t) => (t.id === sampleTask.id ? { ...t, title } : t)) }));
  const renameTask = async (_: string, next: string) => void (title = next);
  renderWithApi(<Shell />, { api: fakeApi({ tree, renameTask }) });

  await pickFromMenu(user, "名前を変える");
  const field = await renameField();
  // メニューがフォーカスを戻す処理(次のタスク)が終わっても奪われない
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.activeElement).toBe(field);
  await user.keyboard("ログインの修正{Enter}");

  expect(await screen.findByRole("heading", { name: "ログインの修正" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "タスクの名前" })).toBeNull();
});

test("名前を変えている途中で ⌘2 で別のワークスペースへ移ると、変えずに終わり、戻っても欄は出ない", async () => {
  const user = userEvent.setup();
  const renameTask = vi.fn(async () => {});
  renderWithApi(<Shell />, { api: fakeApi({ renameTask }) });

  await pickFromMenu(user, "名前を変える");
  await renameField();
  await user.keyboard("書きかけ{Meta>}2{/Meta}");
  expect(await within(sidebar()).findByRole("heading", { name: "task-mgmt" })).toBeTruthy();
  await user.click(within(sidebar()).getByRole("button", { name: "home-lab(返事待ちあり)" }));
  await user.click(await within(sidebar()).findByRole("button", { name: /^fix-zitadel-login/ }));

  expect(await screen.findByRole("heading", { name: "fix-zitadel-login" })).toBeTruthy();
  expect(renameTask).not.toHaveBeenCalled();
});

test("見出しのメニューの「タスクを閉じる」でダイアログを開き、Escape で閉じるとフォーカスがメニューのボタンに戻る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  await pickFromMenu(user, "タスクを閉じる");
  expect(await screen.findByRole("dialog", { name: /閉じ/ })).toBeTruthy();
  await user.keyboard("{Escape}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "タスクのメニュー" }));
});

test("「サイドバー」のボタンでサイドバーを消し、もう一度押すと戻る。⌘⇧S でも切り替わる", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);
  await within(sidebar()).findByRole("heading", { name: "home-lab" });

  const toggle = screen.getByRole("button", { name: "サイドバー" });
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await user.click(toggle);
  expect(screen.queryByRole("navigation", { name: "ワークスペースとタスク" })).toBeNull();
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await user.click(toggle);
  expect(sidebar()).toBeTruthy();

  // サイドバーの中にフォーカスがあるまま隠すと、フォーカスは開閉のボタンへ移る
  within(sidebar()).getByRole("button", { name: "設定" }).focus();
  await user.keyboard("{Meta>}{Shift>}S{/Shift}{/Meta}");
  expect(screen.queryByRole("navigation", { name: "ワークスペースとタスク" })).toBeNull();
  expect(document.activeElement).toBe(toggle);
  await user.keyboard("{Meta>}{Shift>}S{/Shift}{/Meta}");
  expect(sidebar()).toBeTruthy();
});

test("⌘O で切り替えの一覧を開き、⌘2 で 2 番目のワークスペースを選ぶ", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);
  await within(sidebar()).findByRole("heading", { name: "home-lab" });

  await user.keyboard("{Meta>}o{/Meta}");
  expect(await screen.findByRole("dialog", { name: "ワークスペースを切り替える" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // 入力欄にフォーカスがあっても効く
  await user.click(await within(sidebar()).findByRole("button", { name: /^fix-zitadel-login/ }));
  await user.click(await screen.findByRole("textbox", { name: "あなたとして zitadel-tf に送る" }));
  await user.keyboard("{Meta>}2{/Meta}");
  expect(await within(sidebar()).findByRole("heading", { name: "task-mgmt" })).toBeTruthy();
});

test("選んでいたワークスペースが一覧から消えると、次のワークスペースを選ぶ", async () => {
  const user = userEvent.setup();
  let calls = 0;
  const api = fakeApi({
    tree: async () => (calls++ === 0 ? sampleTree : sampleTree.filter((w) => w.name !== "home-lab")),
  });
  const { queryClient } = renderWithApi(<Shell />, { api });

  await user.click(await within(sidebar()).findByRole("button", { name: "home-lab(返事待ちあり)" }));
  await queryClient.invalidateQueries({ queryKey: ["tree"] });

  expect(await within(sidebar()).findByRole("heading", { name: "task-mgmt" })).toBeTruthy();
  expect(within(sidebar()).getByRole("button", { name: /^feat\/login/ })).toBeTruthy();
});

test("ワークスペースを閉じると、選んでいたタスクを外して次のワークスペースを選ぶ", async () => {
  const user = userEvent.setup();
  let closed = false;
  const api = fakeApi({
    tree: async () => (closed ? sampleTree.filter((w) => w.name !== "home-lab") : sampleTree),
    closeTask: async () => {},
    closeWorkspace: async () => {
      closed = true;
      return { dirKept: false, dir: "" };
    },
  });
  renderWithApi(<Shell />, { api });

  await user.click(await within(sidebar()).findByRole("button", { name: /^fix-zitadel-login/ }));
  await user.click(within(sidebar()).getByRole("button", { name: "home-lab を閉じる" }));
  const sheet = await screen.findByRole("dialog", { name: "home-lab を閉じますか?" });
  const close = within(sheet).getByRole("button", { name: "ワークスペースを閉じる" }) as HTMLButtonElement;
  await waitFor(() => expect(close.disabled).toBe(false));
  await user.click(close);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await within(sidebar()).findByRole("heading", { name: "task-mgmt" })).toBeTruthy();
  expect(screen.getByText("タスクかエージェントを選んでください")).toBeTruthy();
});

test("ワークスペースを閉じるシートで止まるタスクを開くと、シートを閉じてそのタスクの会話を出す", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />, { api: fakeApi({ checkClose: async () => sampleBlockers }) });

  await user.click(await within(sidebar()).findByRole("button", { name: "home-lab を閉じる" }));
  const sheet = await screen.findByRole("dialog", { name: "home-lab を閉じますか?" });
  await user.click(await within(sheet).findByRole("button", { name: "コールバックを揃える を開く" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText("あなた ⇄ オーケストレーター")).toBeTruthy();
});

test("ワークスペースが 1 つも無いと、会話のカードに作るボタンを出す", async () => {
  renderWithApi(<Shell />, { api: fakeApi({ tree: async () => [] }) });

  const main = screen.getByRole("main");
  expect(await within(main).findByText("ワークスペースがありません")).toBeTruthy();
  expect(within(main).getByRole("button", { name: "ワークスペースを作る" })).toBeTruthy();
});

test.each([
  ["読み込み中", pending, false],
  ["読み込み失敗", failing, true],
])("ツリーが%sのとき、サイドバーに「ワークスペースがありません」を出さない", async (_, tree, failed) => {
  renderWithApi(<Shell />, { api: fakeApi({ tree }) });

  // 失敗なら、カードに失敗の表示が出るのを待ってから確かめる
  if (failed) expect(await screen.findByRole("alert")).toBeTruthy();
  expect(within(sidebar()).queryByText("ワークスペースがありません")).toBeNull();
  expect(within(sidebar()).getByRole("button", { name: "設定" })).toBeTruthy();
});

test("設定を開いて Escape で閉じると、フォーカスが「設定」に戻る", async () => {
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

test("「新しいタスク」は、選んでいるワークスペースに作るダイアログを出す", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  const button = await screen.findByRole("button", { name: "＋ 新しいタスク" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  await user.click(button);

  expect(screen.getByRole("dialog", { name: "home-lab に新しいタスク" })).toBeTruthy();
});
