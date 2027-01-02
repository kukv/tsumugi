import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleSettings } from "../../testing/samples";
import { RemotePage } from "./RemotePage";

// 中身が読み込まれるのを待って、リモート接続のチェックボックスを引く
async function findRemote() {
  const dialog = await screen.findByRole("region", { name: "リモート接続" });
  const group = await within(dialog).findByRole("group", { name: "開発中の機能" });
  return { dialog, checkbox: within(group).getByRole<HTMLInputElement>("checkbox", { name: "リモート接続" }) };
}

test("リモート接続を入れて保存すると、リモート接続だけを保存する", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(true);
  expect(saveLocations).not.toHaveBeenCalled();
});

test("オンのリモート接続を外して保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={onOpenChange} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), setRemote }),
  });
  const { dialog, checkbox } = await findRemote();
  expect(checkbox.checked).toBe(true);

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(false);
});

// 失敗のあとに取り直すと、画面の値が選んだ値と同じになりうるので、触ったら同じでも送る
test("リモート接続を入れてから外して保存すると、オフを保存する", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(false);
});

test("オフの保存に失敗して画面の値がオフになっても、もう一度保存すると送られる", async () => {
  const user = userEvent.setup();
  let remote = true;
  // 切断は済んで、保存だけが失敗する
  const setRemote = vi.fn(async () => {});
  setRemote.mockImplementationOnce(async () => {
    remote = false;
    throw new ApiError("internal", "予期しないエラーが起きました");
  });
  const settings = vi.fn(async () => ({ ...sampleSettings, remote }));
  const onOpenChange = vi.fn();
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={onOpenChange} />, {
    api: fakeApi({ settings, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  const before = settings.mock.calls.length;
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  await waitFor(() => expect(settings.mock.calls.length).toBeGreaterThan(before));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(2);
  expect(setRemote).toHaveBeenLastCalledWith(false);
});

test("リモート接続の保存に失敗したら理由と入力を残し、もう一度押せば保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  setRemote.mockRejectedValueOnce(new ApiError("internal", "予期しないエラーが起きました"));
  const onOpenChange = vi.fn();
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  expect(checkbox.checked).toBe(true);

  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(2);
  expect(setRemote).toHaveBeenLastCalledWith(true);
});

test("置き場所のフォルダが無くても、リモート接続だけなら保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  renderWithApi(<RemotePage onOpenDialog={() => {}} onDirtyChange={() => {}} />, {
    api: fakeApi({ checkLocation: async () => ({ exists: false, repos: 0 }), setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  const save = within(dialog).getByRole("button", { name: "保存" });
  expect(save).toHaveProperty("disabled", false);
  await user.click(save);

  await waitFor(() => expect(setRemote).toHaveBeenCalledTimes(1));
});

// 閉じたあと、同じキャッシュのまま開き直せるようにする
function Reopener() {
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" disabled={dirty} onClick={() => setOpen(!open)}>
        {open ? "閉じる" : "開き直す"}
      </button>
      {open && <RemotePage onOpenDialog={() => {}} onDirtyChange={setDirty} />}
    </>
  );
}

test("保存したあとに開き直すと、新しい値が出る", async () => {
  const user = userEvent.setup();
  let remote = false;
  let answers = true;
  renderWithApi(<Reopener />, {
    api: fakeApi({
      settings: async () => (answers ? { ...sampleSettings, remote } : new Promise<never>(() => {})),
      setRemote: async (on) => {
        remote = on;
      },
    }),
  });
  const first = await findRemote();

  await user.click(first.checkbox);
  await user.click(within(first.dialog).getByRole("button", { name: "保存" }));
  const close = screen.getByRole("button", { name: "閉じる" });
  await waitFor(() => expect(close).toHaveProperty("disabled", false));
  await user.click(close);
  // 開き直したときの取得は返さず、保存の後に取り直した値が出ることを確かめる
  answers = false;
  await user.click(screen.getByRole("button", { name: "開き直す" }));

  const { checkbox } = await findRemote();
  expect(checkbox.checked).toBe(true);
});

test("再保存に失敗したら、今回の理由を表示する", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  setRemote
    .mockRejectedValueOnce(new ApiError("internal", "PC との接続に失敗しました"))
    .mockRejectedValueOnce(new ApiError("internal", "設定の書き込みに失敗しました"));
  renderWithApi(<RemotePage onDirtyChange={() => {}} onOpenDialog={() => {}} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  const save = within(dialog).getByRole("button", { name: "保存" });
  await user.click(save);
  expect((await within(dialog).findByRole("alert")).textContent).toBe("PC との接続に失敗しました");
  await user.click(save);
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toBe("設定の書き込みに失敗しました"));
});

test("保存したリモート接続がオンなら、接続のダイアログを開ける", async () => {
  const user = userEvent.setup();
  const onOpenDialog = vi.fn();
  let remote = false;
  renderWithApi(<RemotePage onDirtyChange={() => {}} onOpenDialog={onOpenDialog} />, {
    api: fakeApi({
      settings: async () => ({ ...sampleSettings, remote }),
      setRemote: async (on) => {
        remote = on;
      },
    }),
  });
  const { dialog, checkbox } = await findRemote();
  const open = within(dialog).getByRole("button", { name: "リモート接続を開く" });
  expect(open).toHaveProperty("disabled", true);
  await user.click(checkbox);
  expect(open).toHaveProperty("disabled", true);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(open).toHaveProperty("disabled", false));
  await user.click(open);
  expect(onOpenDialog).toHaveBeenCalledWith({ kind: "remote" });
});
