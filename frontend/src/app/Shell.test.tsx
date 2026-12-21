import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { renderWithApi } from "../testing/render";
import { Shell } from "./Shell";

test("ツリーでエージェントを選ぶと会話が出る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Shell />);

  // 選ぶ前は会話を出さない
  expect(await screen.findByText("タスクかエージェントを選んでください")).toBeTruthy();

  await user.click(await screen.findByRole("button", { name: "zitadel-tf 返事待ち" }));

  expect(await screen.findByRole("heading", { name: "あなた ⇄ zitadel-tf" })).toBeTruthy();
  expect(await screen.findByText("main.tf の redirect_uris に足しました。push してよいですか?")).toBeTruthy();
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
