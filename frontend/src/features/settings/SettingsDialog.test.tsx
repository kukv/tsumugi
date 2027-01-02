import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { Api } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBothAISettings, sampleTree } from "../../testing/samples";
import { SettingsDialog, type SettingsPage } from "./SettingsDialog";

function Settings({ initial, onClose }: { initial: SettingsPage; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(initial);
  return (
    <>
      <main tabIndex={-1}>
        <button type="button" onClick={() => setOpen(true)}>
          開く
        </button>
      </main>
      {open && (
        <SettingsDialog
          page={page}
          onPage={setPage}
          workspaces={sampleTree}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          onOpenDialog={() => {}}
          onOpenPolicy={() => {}}
        />
      )}
    </>
  );
}

async function start(initial: SettingsPage = { kind: "general" }, overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const onClose = vi.fn();
  renderWithApi(<Settings initial={initial} onClose={onClose} />, { api: fakeApi(overrides) });
  const opener = screen.getByRole("button", { name: "開く" });
  await user.click(opener);
  return { user, onClose, opener };
}

type User = ReturnType<typeof userEvent.setup>;
const settings = () => screen.getByRole("dialog", { name: "設定" });
const nav = () => within(screen.getByRole("navigation", { name: "設定の分類" }));
const keepField = () =>
  screen.findByRole<HTMLInputElement>("spinbutton", { name: "クローズ済みのエージェントを残す数" });
const discard = () => screen.findByRole("dialog", { name: "変更を破棄" });
const answer = async (user: User, name: string) => user.click(within(await discard()).getByRole("button", { name }));

// 手前の幕を押す。幕には役割も名前も無いので、ダイアログの直前の要素で引く
const clickOutside = async (user: User, dialog: HTMLElement) => user.click(dialog.previousElementSibling!);

const closings: [string, (user: User) => Promise<void>][] = [
  ["「閉じる」", (user) => user.click(within(settings()).getByRole("button", { name: "閉じる" }))],
  ["Esc", (user) => user.keyboard("{Escape}")],
  ["外側のクリック", (user) => clickOutside(user, settings())],
];

test("設定の分類とワークスペースの名前が並ぶ", async () => {
  await start();
  for (const name of ["全般", "置き場所", "AI とモデル", "リモート接続", ...sampleTree.map((w) => w.title)]) {
    expect(nav().getByRole("button", { name })).toBeTruthy();
  }
  expect(nav().getByRole("button", { name: "全般" }).getAttribute("aria-current")).toBe("page");
  expect(await keepField()).toBeTruthy();
});

test.each(closings)("変更が無ければ、%sで確かめずに閉じ、開いた元へフォーカスを戻す", async (_, close) => {
  const { user, onClose, opener } = await start();
  await keepField();
  await close(user);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test.each(closings)(
  "変更したまま%sで閉じると確かめ、キャンセルで値が残り、破棄で閉じて開いた元へフォーカスを戻す",
  async (_, close) => {
    const { user, onClose, opener } = await start();
    const field = await keepField();
    await user.clear(field);
    await user.type(field, "23");

    await close(user);
    await answer(user, "キャンセル");
    expect(onClose).not.toHaveBeenCalled();
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("23");
    await waitFor(() => expect(settings().contains(document.activeElement)).toBe(true));

    await close(user);
    await answer(user, "破棄");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  },
);

test("変更したまま分類を移ると確かめ、キャンセルで値が残り、破棄で移る", async () => {
  const { user } = await start();
  const field = await keepField();
  fireEvent.change(field, { target: { value: "23" } });
  const pick = (name: string) => user.click(nav().getByRole("button", { name }));
  await pick("置き場所");
  await answer(user, "キャンセル");
  expect(field.value).toBe("23");

  await pick("置き場所");
  await answer(user, "破棄");
  expect(await screen.findByRole("list", { name: "リポジトリの置き場所" })).toBeTruthy();
  await pick("全般");
  expect(await keepField()).toHaveProperty("value", "5");
});

// macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。fireEvent で同じにする
test.each([
  ["閉じる", "「閉じる」"],
  ["置き場所", "分類"],
])("破棄の確かめを Esc で閉じると、確かめだけが閉じ、押した%sへフォーカスが戻る(%s)", async (name) => {
  const { user, onClose } = await start();
  fireEvent.change(await keepField(), { target: { value: "23" } });
  const pressed = within(settings()).getByRole("button", { name });
  fireEvent.click(pressed);
  await discard();
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(pressed));
  expect(settings()).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

test("AI をオフにする確かめを Esc で閉じると、確かめだけが閉じ、「保存」へフォーカスが戻る", async () => {
  const { user, onClose } = await start({ kind: "ai" }, { settings: async () => sampleBothAISettings });
  await user.click(await screen.findByRole("checkbox", { name: "Claude を使う" }));
  const save = screen.getByRole("button", { name: "保存" });
  fireEvent.click(save);
  await screen.findByRole("dialog", { name: "AI をオフ" });
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(save));
  expect(settings()).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

test("保存して押せなくなったボタンからは、設定の枠へフォーカスが移る", async () => {
  const saveKeepClosed = vi.fn(async () => {});
  const { user } = await start({ kind: "general" }, { saveKeepClosed });
  fireEvent.change(await keepField(), { target: { value: "23" } });
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saveKeepClosed).toHaveBeenCalledWith(23));
  await waitFor(() => expect(document.activeElement).toBe(settings()));
});

test("AI をオフにする確かめから保存したときも、フォーカスが設定の中に残る", async () => {
  let finish = () => {};
  const saveAISettings = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const { user } = await start({ kind: "ai" }, { settings: async () => sampleBothAISettings, saveAISettings });
  await user.click(await screen.findByRole("checkbox", { name: "Claude を使う" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await user.click(await screen.findByRole("button", { name: "オフにして保存" }));
  await waitFor(() => expect(saveAISettings).toHaveBeenCalled());
  await waitFor(() => expect(document.activeElement).toBe(settings()));
  finish();
});
