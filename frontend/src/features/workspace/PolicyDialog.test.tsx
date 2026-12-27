import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleTree } from "../../testing/samples";
import { PolicyDialog } from "./PolicyDialog";

// 表示名を変えたワークスペース。name は home-lab のまま
const workspace = { ...sampleTree[0], title: "自宅" };
const before = { text: "元の方針", exists: true };

async function open(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const savePolicy = vi.fn<Api["savePolicy"]>(async (_name, text) => ({
    saved: true,
    current: { text, exists: true },
  }));
  renderWithApi(<PolicyDialog workspace={workspace} onClose={onClose} />, {
    api: fakeApi({ policy: async () => before, savePolicy, ...overrides }),
  });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "tsumugi.md" });
  const rewrite = async (text: string) => {
    await user.clear(field);
    await user.type(field, text);
  };
  return { user, onClose, savePolicy, field, rewrite };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

test("題には表示名を出し、読み込みには作ったときの名前を渡す", async () => {
  const policy = vi.fn(async () => before);
  await open({ policy });
  expect(screen.getByRole("dialog", { name: "自宅 の方針" })).toBeTruthy();
  expect(policy).toHaveBeenCalledWith("home-lab");
});

test("今の方針と、効くタイミングを出し、変更するまで保存できない", async () => {
  const { field } = await open();
  expect(field.value).toBe("元の方針");
  expect(screen.getByText(/動いているものには、アプリを起動し直して再開したときから効きます/)).toBeTruthy();
  expect(screen.queryByText(/まだファイルがありません/)).toBeNull();
  expect(button("保存").disabled).toBe(true);
});

test("ファイルが無ければ、雛形であることを知らせる", async () => {
  const { field } = await open({ policy: async () => ({ text: "雛形", exists: false }) });
  expect(field.value).toBe("雛形");
  expect(screen.getByText("まだファイルがありません。雛形を表示しています。")).toBeTruthy();
});

test("保存すると、書いた文と編集の元を渡して閉じる", async () => {
  const { user, onClose, savePolicy, rewrite } = await open();
  await rewrite("新しい方針");
  await user.click(button("保存"));
  expect(savePolicy).toHaveBeenCalledWith("home-lab", "新しい方針", "元の方針");
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test("保存に失敗したら理由を出し、書いた文を残す", async () => {
  const { user, onClose, field, rewrite } = await open({
    savePolicy: () => Promise.reject(new ApiError("conflict", "方針ファイルを書けません")),
  });
  await rewrite("新しい方針");
  await user.click(button("保存"));
  expect(await screen.findByText("方針ファイルを書けません")).toBeTruthy();
  expect(field.value).toBe("新しい方針");
  expect(onClose).not.toHaveBeenCalled();
});

test("ほかで変更されていたら、書いた文を残して知らせ、「上書き保存」で今の方針を元に保存し直す", async () => {
  const savePolicy = vi
    .fn<Api["savePolicy"]>()
    .mockResolvedValueOnce({ saved: false, current: { text: "ほかの変更", exists: true } })
    .mockResolvedValue({ saved: true, current: { text: "新しい方針", exists: true } });
  const { user, onClose, field, rewrite } = await open({ savePolicy });
  await rewrite("新しい方針");
  await user.click(button("保存"));
  expect(await screen.findByText("ほかで変更されています。")).toBeTruthy();
  expect(field.value).toBe("新しい方針");
  expect(onClose).not.toHaveBeenCalled();

  await user.click(button("上書き保存"));
  expect(savePolicy).toHaveBeenLastCalledWith("home-lab", "新しい方針", "ほかの変更");
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test("ほかで変更されていたら、読み込み直した方針から編集を続けられる", async () => {
  const savePolicy = vi
    .fn<Api["savePolicy"]>()
    .mockResolvedValueOnce({ saved: false, current: { text: "ほかの変更", exists: true } })
    .mockResolvedValue({ saved: true, current: { text: "", exists: true } });
  const { user, field, rewrite } = await open({ savePolicy });
  await rewrite("新しい方針");
  await user.click(button("保存"));
  await user.click(await screen.findByRole("button", { name: "編集を破棄して再読み込み" }));
  expect(field.value).toBe("ほかの変更");
  expect(screen.queryByText("ほかで変更されています。")).toBeNull();
  expect(button("保存").disabled).toBe(true);

  await rewrite("書き直し");
  await user.click(button("保存"));
  expect(savePolicy).toHaveBeenLastCalledWith("home-lab", "書き直し", "ほかの変更");
});

test("変更が無ければ、すぐ閉じる", async () => {
  const { user, onClose } = await open();
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test.each<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
  ["Esc", (user) => user.keyboard("{Escape}")],
  ["キャンセル", (user) => user.click(button("キャンセル"))],
  ["×", (user) => user.click(button("閉じる"))],
])("保存していない変更があれば、%s で閉じる前に確かめる", async (_, leave) => {
  const { user, onClose, field, rewrite } = await open();
  await rewrite("新しい方針");
  await leave(user);
  expect(onClose).not.toHaveBeenCalled();

  await user.click(button("編集を続行"));
  expect(field.value).toBe("新しい方針");
  expect(document.activeElement).toBe(field);

  await leave(user);
  await user.click(button("破棄して閉じる"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("読み込めなければ理由を出し、再試行で編集できる", async () => {
  const user = userEvent.setup();
  const policy = vi
    .fn<Api["policy"]>()
    .mockRejectedValueOnce(new ApiError("conflict", "文字コードが UTF-8 ではありません"))
    .mockResolvedValue(before);
  renderWithApi(<PolicyDialog workspace={workspace} onClose={() => {}} />, { api: fakeApi({ policy }) });
  expect(await screen.findByText("文字コードが UTF-8 ではありません")).toBeTruthy();
  await user.click(button("再試行"));
  expect(await screen.findByRole("textbox", { name: "tsumugi.md" })).toBeTruthy();
});
