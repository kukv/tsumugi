import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleSettings } from "../../testing/samples";
import { SettingsDialog } from "./SettingsDialog";

// 欄の説明(aria-describedby の先)の文を返す
function noteOf(input: HTMLElement): string | null {
  const id = input.getAttribute("aria-describedby");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

test("設定で {script} のないコマンドを保存するとエラーが欄の下に出る", async () => {
  const user = userEvent.setup();
  const saveSettings = vi.fn(async () => {
    throw new ApiError("validation", "コマンドに {script} を入れてください");
  });
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, { api: fakeApi({ saveSettings }) });
  // 設定を読み終えてから欄を出す
  const input = await screen.findByRole("textbox", { name: "ターミナルを開くコマンド" });
  const dialog = screen.getByRole("dialog", { name: "設定" });
  expect((input as HTMLInputElement).value).toBe("open -a Terminal {script}");

  await user.clear(input);
  await user.type(input, "open -a iTerm");
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ terminalCommand: "open -a iTerm" }));
  expect(await within(dialog).findByText("コマンドに {script} を入れてください")).toBeTruthy();
  expect(noteOf(input)).toBe("コマンドに {script} を入れてください");
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("既定に戻すで、Go が返した既定のコマンドが欄に入る", async () => {
  const user = userEvent.setup();
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({
      settings: async () => ({
        ...sampleSettings,
        terminalCommand: "open -a iTerm {script}",
        defaultTerminalCommand: "open -a Ghostty {script}",
      }),
    }),
  });
  const input = (await screen.findByRole("textbox", { name: "ターミナルを開くコマンド" })) as HTMLInputElement;
  const dialog = screen.getByRole("dialog", { name: "設定" });
  expect(input.value).toBe("open -a iTerm {script}");

  await user.click(within(dialog).getByRole("button", { name: "既定に戻す" }));

  expect(input.value).toBe("open -a Ghostty {script}");
});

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
  expect(saveLocations).toHaveBeenCalledWith({ repoRoots: ["/Users/me/ghq"], workspaceRoot: "/Users/me/dev/workspaces" });
});

test("置き場所を変えていなければ、置き場所は保存しない", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });

  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).not.toHaveBeenCalled();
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
