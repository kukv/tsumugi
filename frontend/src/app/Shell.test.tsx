import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { samplePromotedTask, sampleTask, sampleTree } from "../testing/samples";
import { Shell } from "./Shell";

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
