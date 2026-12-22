import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { sampleTree } from "../testing/samples";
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

  expect(await screen.findByRole("heading", { name: "あなた ⇄ zitadel-tf" })).toBeTruthy();
  expect(await screen.findByText("push してよいですか?")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" })).toBeTruthy();
});

test("「サイドバーを隠す」でサイドバーを消し、もう一度押すと戻る。⌘⇧S でも切り替わる", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);
  await within(sidebar()).findByRole("heading", { name: "home-lab" });

  const hide = screen.getByRole("button", { name: "サイドバーを隠す" });
  expect(hide.getAttribute("aria-pressed")).toBe("true");
  await user.click(hide);
  expect(screen.queryByRole("navigation", { name: "ワークスペースとタスク" })).toBeNull();

  const show = screen.getByRole("button", { name: "サイドバーを表示" });
  expect(show.getAttribute("aria-pressed")).toBe("false");
  await user.click(show);
  expect(sidebar()).toBeTruthy();

  await user.keyboard("{Meta>}{Shift>}S{/Shift}{/Meta}");
  expect(screen.queryByRole("navigation", { name: "ワークスペースとタスク" })).toBeNull();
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

test("ワークスペースが 1 つも無いと、会話のカードに作るボタンを出す", async () => {
  renderWithApi(<Shell />, { api: fakeApi({ tree: async () => [] }) });

  const main = screen.getByRole("main");
  expect(await within(main).findByText("ワークスペースがありません")).toBeTruthy();
  expect(within(main).getByRole("button", { name: "ワークスペースを作る" })).toBeTruthy();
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
