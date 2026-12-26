import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import App from "../../App";
import { type Api, ApiError, type LocationsInput, type SettingsView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleSettings, sampleTree, sampleUnreadySettings } from "../../testing/samples";

// 最後に見ていたものは localStorage に残るので、テストごとに消す
beforeEach(() => localStorage.clear());

const ghq = "/Users/me/ghq";
const workspaces = "/Users/me/dev/workspaces";

// 保存すると設定が整う Api。pickFolder は渡した順にフォルダを返す
function setupApi(folders: string[], overrides: Partial<Api> = {}) {
  let settings: SettingsView = sampleUnreadySettings;
  const queue = [...folders];
  const saveLocations = vi.fn(async (input: LocationsInput) => {
    settings = { ...sampleSettings, repoRoots: input.repoRoots, workspaceRoot: input.workspaceRoot, ready: true };
  });
  const tree = vi.fn(async () => sampleTree);
  const api = fakeApi({
    settings: async () => settings,
    saveLocations,
    tree,
    pickFolder: async () => queue.shift() ?? "",
    // ワークスペースの置き場所はまだ無い
    checkLocation: async (path) =>
      path === workspaces ? { exists: false, repos: 0 } : { exists: true, repos: path === ghq ? 4 : 0 },
    ...overrides,
  });
  return { api, saveLocations, tree };
}

async function start(api: Api) {
  const user = userEvent.setup();
  renderWithApi(<App />, { api });
  const screenEl = await screen.findByRole("main", { name: "はじめに" });
  return { user, setup: within(screenEl) };
}

const startButton = (setup: ReturnType<typeof within>) => setup.getByRole("button", { name: "始める" });
const rootRow = (setup: ReturnType<typeof within>, path: string) =>
  within(setup.getByRole("list", { name: "リポジトリの置き場所" })).getByRole("group", { name: path });

test("置き場所が決まっていなければ初回の設定画面を出し、シェルは出さない", async () => {
  const { api } = setupApi([]);
  const { setup } = await start(api);

  expect(screen.queryByRole("navigation", { name: "ワークスペースとタスク" })).toBeNull();
  expect(startButton(setup)).toHaveProperty("disabled", true);
});

test("置き場所を足すとリポジトリの数を出し、0 個なら「リポジトリがありません」と出す。全部で 0 個なら始められない", async () => {
  const { api } = setupApi(["/Users/me/empty", ghq]);
  const { user, setup } = await start(api);

  await user.type(setup.getByRole("textbox", { name: "ワークスペースの置き場所" }), workspaces);
  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  expect(await within(rootRow(setup, "/Users/me/empty")).findByText("リポジトリがありません")).toBeTruthy();
  expect(startButton(setup)).toHaveProperty("disabled", true);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  expect(await within(rootRow(setup, ghq)).findByText("4 個")).toBeTruthy();
  await waitFor(() => expect(startButton(setup)).toHaveProperty("disabled", false));
});

test("フォルダを選ばずに閉じたら何も足さない", async () => {
  const { api } = setupApi([""]);
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));

  expect(setup.queryByRole("list", { name: "リポジトリの置き場所" })).toBeNull();
});

test("ワークスペースの置き場所が無ければ、始めるときに作ると出す", async () => {
  const { api } = setupApi([workspaces]);
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "ワークスペースの置き場所を選ぶ" }));

  expect((setup.getByRole("textbox", { name: "ワークスペースの置き場所" }) as HTMLInputElement).value).toBe(workspaces);
  expect(await setup.findByText("フォルダがありません。始めるときに作ります")).toBeTruthy();
});

test("ワークスペースの置き場所は打つたびには調べず、欄を離れたときに調べる。打っている間は前の結果を出さない", async () => {
  const checkLocation = vi.fn(async (path: string) =>
    path === workspaces ? { exists: false, repos: 0 } : { exists: true, repos: 4 },
  );
  const { api } = setupApi([ghq], { checkLocation });
  const { user, setup } = await start(api);
  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  const field = setup.getByRole("textbox", { name: "ワークスペースの置き場所" });

  await user.type(field, workspaces);
  expect(checkLocation.mock.calls.map(([p]) => p)).toEqual([ghq]);
  // まだ調べていないので始められない
  expect(startButton(setup)).toHaveProperty("disabled", true);
  await user.tab();
  expect(await setup.findByText("フォルダがありません。始めるときに作ります")).toBeTruthy();
  expect(checkLocation.mock.calls.map(([p]) => p)).toEqual([ghq, workspaces]);

  // 打ち直している間は、前の結果を出さない。Enter で決めると調べる(フォームは送らない)
  await user.type(field, "2");
  expect(setup.queryByText("フォルダがありません。始めるときに作ります")).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(checkLocation.mock.calls.map(([p]) => p)).toEqual([ghq, workspaces, `${workspaces}2`]));
});

test("ワークスペースの置き場所の中にリポジトリがあれば、別のフォルダにするよう出し、始められない", async () => {
  // リポジトリの置き場所と同じフォルダを選んだ
  const { api } = setupApi([ghq, ghq]);
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  expect(await within(rootRow(setup, ghq)).findByText("4 個")).toBeTruthy();
  await user.click(setup.getByRole("button", { name: "ワークスペースの置き場所を選ぶ" }));

  expect(
    await setup.findByText("この中にリポジトリがあります。ワークスペースは別のフォルダにしてください"),
  ).toBeTruthy();
  expect(startButton(setup)).toHaveProperty("disabled", true);
});

test("ghq root が分かれば候補として 1 押しで足せる", async () => {
  const { api } = setupApi([], { suggestedRepoRoot: async () => ghq });
  const { user, setup } = await start(api);

  await user.click(await setup.findByRole("button", { name: `候補: ${ghq}` }));

  expect(await within(rootRow(setup, ghq)).findByText("4 個")).toBeTruthy();
  // 足したら候補は消える
  expect(setup.queryByRole("button", { name: `候補: ${ghq}` })).toBeNull();
});

test("始めると置き場所を保存し、設定とツリーを取り直してシェルを出す", async () => {
  const { api, saveLocations, tree } = setupApi([ghq]);
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  await user.type(setup.getByRole("textbox", { name: "ワークスペースの置き場所" }), workspaces);
  await user.tab();
  await waitFor(() => expect(startButton(setup)).toHaveProperty("disabled", false));
  const before = tree.mock.calls.length;
  await user.click(startButton(setup));

  expect(saveLocations).toHaveBeenCalledWith({ repoRoots: [ghq], workspaceRoot: workspaces });
  expect(await screen.findByRole("navigation", { name: "ワークスペースとタスク" })).toBeTruthy();
  expect(screen.queryByRole("main", { name: "はじめに" })).toBeNull();
  await waitFor(() => expect(tree.mock.calls.length).toBeGreaterThan(before));
});

test("保存のあとの取り込みに失敗したら理由を出し、もう一度始められる", async () => {
  const { api, saveLocations } = setupApi([ghq]);
  saveLocations.mockRejectedValueOnce(new ApiError("conflict", "ワークスペースを取り込めませんでした"));
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  await user.type(setup.getByRole("textbox", { name: "ワークスペースの置き場所" }), workspaces);
  await user.tab();
  await waitFor(() => expect(startButton(setup)).toHaveProperty("disabled", false));
  await user.click(startButton(setup));

  expect((await setup.findByRole("alert")).textContent).toBe("ワークスペースを取り込めませんでした");
  await user.click(startButton(setup));
  expect(await screen.findByRole("navigation", { name: "ワークスペースとタスク" })).toBeTruthy();
  expect(saveLocations).toHaveBeenCalledTimes(2);
});

test("置き場所を外せる", async () => {
  const { api } = setupApi([ghq]);
  const { user, setup } = await start(api);

  await user.click(setup.getByRole("button", { name: "置き場所を足す" }));
  await user.click(setup.getByRole("button", { name: `${ghq} を外す` }));

  expect(setup.queryByRole("list", { name: "リポジトリの置き場所" })).toBeNull();
});
