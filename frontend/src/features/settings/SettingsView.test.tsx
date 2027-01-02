import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { renderWithApi } from "../../testing/render";
import { sampleTree } from "../../testing/samples";
import { type SettingsPage, SettingsView } from "./SettingsView";

function Settings() {
  const [page, setPage] = useState<SettingsPage>({ kind: "general" });
  return (
    <SettingsView
      page={page}
      onPage={setPage}
      workspaces={sampleTree}
      onDirtyChange={() => {}}
      onOpenDialog={() => {}}
      onOpenPolicy={() => {}}
    />
  );
}

test("設定の分類とワークスペースの名前が並ぶ", async () => {
  renderWithApi(<Settings />);
  const nav = within(screen.getByRole("navigation", { name: "設定の分類" }));
  for (const name of ["全般", "置き場所", "AI とモデル", "リモート接続", ...sampleTree.map((w) => w.title)]) {
    expect(nav.getByRole("button", { name })).toBeTruthy();
  }
  expect(nav.getByRole("button", { name: "全般" }).getAttribute("aria-current")).toBe("page");
  expect(await screen.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" })).toBeTruthy();
});

test("変更したまま分類を移ると確かめ、キャンセルで値が残り、破棄で移る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Settings />);
  const field = await screen.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" });
  fireEvent.change(field, { target: { value: "23" } });
  const pick = (name: string) =>
    user.click(within(screen.getByRole("navigation", { name: "設定の分類" })).getByRole("button", { name }));
  await pick("置き場所");
  const discard = () => screen.findByRole("dialog", { name: "変更を破棄" });
  await user.click(within(await discard()).getByRole("button", { name: "キャンセル" }));
  expect(field).toHaveProperty("value", "23");

  await pick("置き場所");
  await user.click(within(await discard()).getByRole("button", { name: "破棄" }));
  expect(await screen.findByRole("list", { name: "リポジトリの置き場所" })).toBeTruthy();
  await pick("全般");
  expect(await screen.findByRole("spinbutton")).toHaveProperty("value", "5");
});
