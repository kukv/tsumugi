import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import { fakeApi } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleWindows } from "../../testing/fakeRemote";
import { renderWithApi } from "../../testing/render";
import { sampleSettings } from "../../testing/samples";
import { useTrees } from "../workspace/useTree";
import { SettingsDialog } from "./SettingsDialog";

// シェルと同じくツリーを読んでいる状態にする(保存の後の取り直しを確かめるため)
const machines = [onlyLocal];
function TreeReader() {
  useTrees(machines);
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
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  // 読み込み中は「保存」が押せないので、中身が出てから押す
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).not.toHaveBeenCalled();
});

test("手元以外の PC を見ているときは、題にその PC の名前を出し、その PC の置き場所を保存する", async () => {
  const user = userEvent.setup();
  const local = vi.fn(async () => {});
  const saveLocations = vi.fn(async () => {});
  const remote = fakeRemote({
    machines: [sampleLocal, sampleWindows],
    apis: { [sampleWindows.id]: fakeApi({ saveLocations }) },
  });
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({ saveLocations: local }),
    remote,
    machine: sampleWindows,
  });
  const dialog = within(await screen.findByRole("dialog", { name: "設定（win-desktop）" }));
  await user.click(await dialog.findByRole("button", { name: "/Users/me/src を外す" }));
  await waitFor(() => expect(dialog.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false));
  await user.click(dialog.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saveLocations).toHaveBeenCalledTimes(1));
  expect(local).not.toHaveBeenCalled();
});

test("手元の PC の設定にだけ「リモート接続」の欄を出す", async () => {
  const remote = fakeRemote({ machines: [sampleLocal, sampleWindows] });
  const local = renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, { remote });
  expect(await screen.findByRole("region", { name: "リモート接続" })).toBeTruthy();
  local.unmount();

  const remoteSettings = vi.fn(remote.api.remoteSettings);
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    remote: { ...remote, api: { ...remote.api, remoteSettings } },
    machine: sampleWindows,
  });
  await screen.findByRole("list", { name: "リポジトリの置き場所" });
  expect(screen.queryByRole("region", { name: "リモート接続" })).toBeNull();
  expect(remoteSettings).not.toHaveBeenCalled();
});

test("リモート接続の設定を読めなければ欄の中に理由を出し、置き場所は保存できる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const remote = fakeRemote({
    machines: [sampleLocal],
    api: { remoteSettings: () => Promise.reject(new ApiError("conflict", "設定のファイルが壊れています")) },
  });
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, { api: fakeApi({ saveLocations }), remote });
  const section = await screen.findByRole("region", { name: "リモート接続" });
  expect(within(section).getByText("設定のファイルが壊れています")).toBeTruthy();

  await user.click(await screen.findByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saveLocations).toHaveBeenCalledOnce());
});
