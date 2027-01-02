import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleSettings } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { LocationsPage } from "./LocationsPage";

// シェルと同じくツリーを読んでいる状態にする(保存の後の取り直しを確かめるため)
function TreeReader() {
  useTree();
  return null;
}

test("置き場所を外して保存できる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<LocationsPage onDirtyChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("region", { name: "置き場所" });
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
  renderWithApi(<LocationsPage onDirtyChange={() => {}} />);
  const dialog = await screen.findByRole("region", { name: "置き場所" });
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
      <LocationsPage onDirtyChange={() => {}} />
    </>,
    { api: fakeApi({ saveLocations, settings, tree }) },
  );
  await waitFor(() => expect(tree).toHaveBeenCalled());
  const dialog = await screen.findByRole("region", { name: "置き場所" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  const before = { settings: settings.mock.calls.length, tree: tree.mock.calls.length };

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("ワークスペースを取り込めませんでした");
  expect(settings.mock.calls.length).toBeGreaterThan(before.settings);
  expect(tree.mock.calls.length).toBeGreaterThan(before.tree);
});

test("置き場所の設定では、ワークスペースの置き場所が無ければ保存するときに作ると出す", async () => {
  renderWithApi(<LocationsPage onDirtyChange={() => {}} />, {
    api: fakeApi({
      checkLocation: async (path) =>
        path === "/Users/me/dev/workspaces" ? { exists: false, repos: 0 } : { exists: true, repos: 2 },
    }),
  });

  expect(await screen.findByText("フォルダがありません。保存時に作成します")).toBeTruthy();
});
