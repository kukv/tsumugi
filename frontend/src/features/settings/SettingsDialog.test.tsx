import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleSettings } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { SettingsDialog } from "./SettingsDialog";

// シェルと同じくツリーを読んでいる状態にする(保存の後の取り直しを確かめるため)
function TreeReader() {
  useTree();
  return null;
}

test("置き場所を外して保存できる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  const roots = await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  // 置き場所ごとの数は sampleRepos から数える
  expect(await within(within(roots).getByRole("group", { name: "/Users/me/src" })).findByText("2 個")).toBeTruthy();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).toHaveBeenCalledWith({
    repoRoots: ["/Users/me/ghq"],
    workspaceRoot: "/Users/me/dev/workspaces",
  });
});

test("置き場所を全部外すと保存できない", async () => {
  const user = userEvent.setup();
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/ghq を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));

  expect(within(dialog).getByRole("button", { name: "保存" })).toHaveProperty("disabled", true);
});

test("置き場所の保存のあとの取り込みに失敗しても、設定とツリーを取り直して理由を出す", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("conflict", "ワークスペースを取り込めませんでした");
  });
  const settings = vi.fn(async () => sampleSettings);
  const tree = vi.fn(async () => []);
  // ツリーはシェルが読んでいる
  renderWithApi(
    <>
      <TreeReader />
      <SettingsDialog open onOpenChange={() => {}} />
    </>,
    { api: fakeApi({ saveLocations, settings, tree }) },
  );
  await waitFor(() => expect(tree).toHaveBeenCalled());
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  const before = { settings: settings.mock.calls.length, tree: tree.mock.calls.length };

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("ワークスペースを取り込めませんでした");
  expect(settings.mock.calls.length).toBeGreaterThan(before.settings);
  expect(tree.mock.calls.length).toBeGreaterThan(before.tree);
});

test("設定のダイアログでは、ワークスペースの置き場所が無ければ保存するときに作ると出す", async () => {
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({
      checkLocation: async (path) =>
        path === "/Users/me/dev/workspaces" ? { exists: false, repos: 0 } : { exists: true, repos: 2 },
    }),
  });

  expect(await screen.findByText("フォルダがありません。保存時に作成します")).toBeTruthy();
});

test("何も変えずに保存すると、何も保存せずに閉じる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  // 読み込み中は「保存」が押せないので、中身が出てから押す
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).not.toHaveBeenCalled();
  expect(setRemote).not.toHaveBeenCalled();
});

// 中身が読み込まれるのを待って、リモート接続のチェックボックスを引く
async function findRemote() {
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  const group = await within(dialog).findByRole("group", { name: "開発中の機能" });
  return { dialog, checkbox: within(group).getByRole<HTMLInputElement>("checkbox", { name: "リモート接続" }) };
}

test("リモート接続を入れて保存すると、リモート接続だけを保存して閉じる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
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
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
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
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(false);
});

test("置き場所の保存に失敗しても、オフは送られている", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");
  expect(setRemote).toHaveBeenCalledWith(false);
  expect(onOpenChange).not.toHaveBeenCalled();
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
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ settings, setRemote }) });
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

test("保存を押し直すと、前の失敗の理由は消えて、今回の理由が出る", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  // 1 回目はオフが成功して置き場所が失敗、2 回目はオフが失敗する
  const setRemote = vi.fn(async () => {});
  setRemote
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new ApiError("internal", "予期しないエラーが起きました"));
  renderWithApi(<SettingsDialog open onOpenChange={vi.fn()} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");

  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toBe("予期しないエラーが起きました"));
});

test("置き場所の保存に失敗したら、リモート接続は保存しない", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");
  expect(setRemote).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

test.each([
  ["オン", false, ["saveLocations", "setRemote true"]],
  ["オフ", true, ["setRemote false", "saveLocations"]],
])("置き場所と一緒に%sにすると、オフは置き場所の前、オンはあとに保存する", async (_, remote, order) => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({
      settings: async () => ({ ...sampleSettings, remote }),
      saveLocations: async () => {
        calls.push("saveLocations");
      },
      setRemote: async (on) => {
        calls.push(`setRemote ${on}`);
      },
    }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(calls).toEqual(order);
});

test("リモート接続の保存に失敗したら理由を出して閉じず、もう一度押せば保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  setRemote.mockRejectedValueOnce(new ApiError("internal", "予期しないエラーが起きました"));
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(checkbox.checked).toBe(true);

  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(2);
  expect(setRemote).toHaveBeenLastCalledWith(true);
});

test("置き場所のフォルダが無くても、リモート接続だけなら保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({ checkLocation: async () => ({ exists: false, repos: 0 }), setRemote }),
  });
  const { dialog, checkbox } = await findRemote();
  await within(dialog).findByText("フォルダがありません。保存時に作成します");

  await user.click(checkbox);
  const save = within(dialog).getByRole("button", { name: "保存" });
  expect(save).toHaveProperty("disabled", false);
  await user.click(save);

  await waitFor(() => expect(setRemote).toHaveBeenCalledTimes(1));
});

// 閉じたあと、同じキャッシュのまま開き直せるようにする
function Reopener() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        開き直す
      </button>
      <SettingsDialog open={open} onOpenChange={setOpen} />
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
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 開き直したときの取得は返さず、保存の後に取り直した値が出ることを確かめる
  answers = false;
  await user.click(screen.getByRole("button", { name: "開き直す" }));

  const { checkbox } = await findRemote();
  expect(checkbox.checked).toBe(true);
});
