import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError, type MachineView } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import { fakeApi } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleOffline, sampleWindows } from "../../testing/fakeRemote";
import { renderWithApi } from "../../testing/render";
import { sampleSettings, sampleUnreadySettings } from "../../testing/samples";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";

function open(machines: MachineView[], machine: MachineView, windows: Partial<Api> = {}) {
  const localCreate = vi.fn(async () => {});
  const create = vi.fn(async () => {});
  const onCreated = vi.fn();
  const remote = fakeRemote({
    machines,
    apis: { [sampleWindows.id]: fakeApi({ createWorkspace: create, ...windows }) },
  });
  renderWithApi(<NewWorkspaceDialog open onOpenChange={() => {}} machines={machines} onCreated={onCreated} />, {
    api: fakeApi({ createWorkspace: localCreate }),
    remote,
    machine,
  });
  return { user: userEvent.setup(), localCreate, create, onCreated };
}

const name = () => screen.getByRole("textbox", { name: "名前" });
const submit = () => screen.getByRole("button", { name: "作成" });

test("つながっている PC が 1 台なら、作る先を選ばせない", async () => {
  const { user, localCreate, onCreated } = open([onlyLocal, sampleOffline], onlyLocal);
  expect(screen.queryByRole("radiogroup")).toBeNull();
  await user.type(name(), "blog{Enter}");
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("local", "blog"));
  expect(localCreate).toHaveBeenCalledWith("blog");
});

test("既定は見ている PC で、選び直しても名前は残り、選んだ PC に作る", async () => {
  const { user, localCreate, create, onCreated } = open([sampleLocal, sampleWindows], sampleWindows);
  expect(screen.getByRole("radio", { name: "win-desktop" }).getAttribute("aria-checked")).toBe("true");
  await user.type(name(), "blog");
  await user.click(screen.getByRole("radio", { name: "この PC" }));
  expect(name()).toHaveProperty("value", "blog");
  await user.click(submit());
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("local", "blog"));
  expect(localCreate).toHaveBeenCalledWith("blog");
  expect(create).not.toHaveBeenCalled();
});

test("置き場所が決まっていない PC では、パスで置き場所を入れて保存してから作る", async () => {
  let ready = false;
  const calls: string[] = [];
  const saveLocations = vi.fn<Api["saveLocations"]>(async () => {
    calls.push("save");
    ready = true;
  });
  const { user, onCreated } = open([sampleLocal, sampleWindows], sampleWindows, {
    settings: async () => (ready ? sampleSettings : sampleUnreadySettings),
    saveLocations,
    createWorkspace: async () => void calls.push("create"),
    checkLocation: async (path) => ({ exists: true, repos: path === "/home/me/src" ? 3 : 0 }),
  });
  expect(await screen.findByText("win-desktop の置き場所がまだ決まっていません。")).toBeTruthy();
  // ほかの PC のフォルダは、手元のダイアログでは選べない
  expect(screen.queryByRole("button", { name: "ワークスペースの置き場所を選択" })).toBeNull();
  await user.type(name(), "blog");
  expect(submit()).toHaveProperty("disabled", true);

  await user.type(screen.getByRole("textbox", { name: "追加するフォルダのパス" }), "/home/me/src{Enter}");
  expect(await screen.findByText("3 個")).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "ワークスペースの置き場所" }), "/home/me/ws");
  await user.tab();
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  await user.click(submit());

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleWindows.id, "blog"));
  expect(saveLocations).toHaveBeenCalledWith({ repoRoots: ["/home/me/src"], workspaceRoot: "/home/me/ws" });
  expect(calls).toEqual(["save", "create"]);
});

test("途中で切れて作れなければ、理由を出して名前を残す", async () => {
  const message = "接続が切れているため、実行できません";
  const { user, onCreated } = open([sampleLocal, sampleWindows], sampleWindows, {
    createWorkspace: () => Promise.reject(new ApiError("unavailable", message)),
  });
  await user.type(name(), "blog");
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  await user.click(submit());
  expect(await screen.findByText(message)).toBeTruthy();
  expect(name()).toHaveProperty("value", "blog");
  expect(onCreated).not.toHaveBeenCalled();
});
