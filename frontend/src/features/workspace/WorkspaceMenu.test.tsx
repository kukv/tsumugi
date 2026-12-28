import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { MachineView, WorkspaceView } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import type { Platform } from "../../app/platform";
import { sampleIncompatible, sampleLocal, sampleWindows, sampleWsl } from "../../testing/fakeRemote";
import { renderWithApi } from "../../testing/render";
import { sampleManyWorkspaces, sampleTree } from "../../testing/samples";
import { WorkspaceMenu } from "./WorkspaceMenu";

// メニューを開いて描く
function open(workspaces: WorkspaceView[], current: WorkspaceView | null = workspaces[0], platform?: Platform) {
  const handlers = {
    onPick: vi.fn(),
    onNew: vi.fn(),
    onClose: vi.fn(),
    onEditPolicy: vi.fn(),
    onOpenPolicy: vi.fn(),
    onToggleSpecReview: vi.fn(),
    onToggleSandbox: vi.fn(),
    onRename: vi.fn(),
  };
  function Harness() {
    const [shown, setShown] = useState(true);
    return (
      <WorkspaceMenu
        machines={[{ machine: onlyLocal, workspaces }]}
        current={current}
        open={shown}
        onOpenChange={setShown}
        trigger={<button>切り替える</button>}
        {...handlers}
      />
    );
  }
  renderWithApi(<Harness />, { platform });
  return { user: userEvent.setup(), ...handlers };
}

const menu = () => screen.getByRole("dialog", { name: "ワークスペース" });
// 並んだ行の読み上げの名前(頭文字の印は除き、続く空白は 1 つに数える)
const rows = () =>
  within(menu())
    .getAllByRole("button")
    .map((b) => {
      const copy = b.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return copy.textContent?.replace(/\s+/g, " ").trim();
    });

test("ツリーの順に返事待ちの件数と ⌘ の番号を付けて並べ、その下に作る・名前の変更・方針・spec の承認・サンドボックス・閉じるを置く", () => {
  open(sampleTree);
  expect(rows()).toEqual([
    "home-lab 対応待ち 2 ⌘1",
    "task-mgmt ⌘2",
    "新しいワークスペース",
    "名前を変更",
    "方針を編集",
    "方針を開く",
    "spec の承認: オン",
    "サンドボックス: オン",
    "home-lab を削除",
  ]);
  expect(
    within(menu())
      .getByRole("button", { name: /^home-lab 対応待ち/ })
      .getAttribute("aria-current"),
  ).toBe("true");
});

test("⌘ の番号は先頭の 5 個にだけ付く", () => {
  open(sampleManyWorkspaces);
  expect(rows().slice(0, 7)).toEqual([
    "home-lab 対応待ち 2 ⌘1",
    "task-mgmt ⌘2",
    "dotfiles ⌘3",
    "blog ⌘4",
    "infra ⌘5",
    "sandbox",
    "notes",
  ]);
});

test("Windows では番号を Ctrl+ で出す", () => {
  open(sampleManyWorkspaces, sampleManyWorkspaces[0], "windows");
  expect(rows().slice(0, 6)).toEqual([
    "home-lab 対応待ち 2 Ctrl+1",
    "task-mgmt Ctrl+2",
    "dotfiles Ctrl+3",
    "blog Ctrl+4",
    "infra Ctrl+5",
    "sandbox",
  ]);
});

test("5 個までは絞り込む欄が無い", () => {
  open(sampleManyWorkspaces.slice(0, 5));
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("6 個以上なら絞り込む欄にフォーカスが入り、打つと名前の合う行だけが元の番号のまま残る", async () => {
  const { user } = open(sampleManyWorkspaces.slice(0, 6));
  const field = screen.getByRole("textbox", { name: "絞り込み" });
  expect(document.activeElement).toBe(field);

  await user.keyboard("BLOG");
  expect(rows()).toEqual([
    "blog ⌘4",
    "新しいワークスペース",
    "名前を変更",
    "方針を編集",
    "方針を開く",
    "spec の承認: オン",
    "サンドボックス: オン",
    "home-lab を削除",
  ]);

  await user.keyboard("x");
  expect(rows()).toEqual([
    "新しいワークスペース",
    "名前を変更",
    "方針を編集",
    "方針を開く",
    "spec の承認: オン",
    "サンドボックス: オン",
    "home-lab を削除",
  ]);
  expect(within(menu()).getByText("見つかりません")).toBeTruthy();
});

test("閉じて開き直すと、絞り込みの文字は空に戻る", async () => {
  const { user } = open(sampleManyWorkspaces.slice(0, 6));
  await user.keyboard("blog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: "切り替える" }));
  expect(screen.getByRole("textbox", { name: "絞り込み" })).toHaveProperty("value", "");
  expect(rows()).toHaveLength(13);
});

test("「新しいワークスペース」と「<名前> を閉じる」", async () => {
  const { user, onNew, onClose, onPick } = open(sampleTree, sampleTree[1]);
  await user.click(screen.getByRole("button", { name: "task-mgmt を削除" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledWith("task-mgmt"));

  await user.click(screen.getByRole("button", { name: "切り替える" }));
  await user.click(screen.getByRole("button", { name: "新しいワークスペース" }));
  await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1));
  expect(onPick).not.toHaveBeenCalled();
});

test.each([
  [true, "spec の承認: オン", false],
  [false, "spec の承認: オフ", true],
])("spec の承認が %s なら「%s」を出し、押すと逆に切り替える", async (specReview, label, next) => {
  const ws = { ...sampleTree[0], name: "ws", specReview };
  const { user, onToggleSpecReview } = open([ws], ws);
  // 読み上げでも今の状態が分かるよう、押されている(オン)かを aria-pressed で伝える
  expect(screen.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe(String(specReview));
  await user.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(onToggleSpecReview).toHaveBeenCalledWith("ws", next));
});

test.each([
  [true, "サンドボックス: オン", false],
  [false, "サンドボックス: オフ", true],
])("サンドボックスが %s なら「%s」を出し、押すと逆に切り替える", async (sandbox, label, next) => {
  const ws = { ...sampleTree[0], name: "ws", sandbox };
  const { user, onToggleSandbox } = open([ws], ws);
  // 読み上げでも今の状態が分かるよう、押されている(オン)かを aria-pressed で伝える
  expect(screen.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe(String(sandbox));
  await user.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(onToggleSandbox).toHaveBeenCalledWith("ws", next));
});

test.each([true, false])("Windows では「サンドボックスなし」を出し、選べない(設定は %s)", async (sandbox) => {
  const ws = { ...sampleTree[0], name: "ws", sandbox };
  const { user, onToggleSandbox } = open([ws], ws, "windows");
  const item = screen.getByRole("button", { name: "サンドボックスなし" });
  expect(item).toHaveProperty("disabled", true);
  await user.click(item);
  expect(menu()).toBeTruthy();
  expect(onToggleSandbox).not.toHaveBeenCalled();
});

test("行・絞り込み・削除の項目は表示名を使い、選ぶときは作ったときの名前を渡す", async () => {
  const renamed = { ...sampleManyWorkspaces[1], title: "仕事" };
  const all = sampleManyWorkspaces.map((w, i) => (i === 1 ? renamed : w));
  const { user, onPick } = open(all, renamed);
  await user.keyboard("仕事");
  expect(rows()[0]).toBe("仕事 ⌘2");
  expect(rows()).toContain("仕事 を削除");
  await user.click(screen.getByRole("button", { name: /^仕事 ⌘2/ }));
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("local", "task-mgmt"));
});

test("選んでいるワークスペースが無ければ、名前の変更・方針・spec の承認・サンドボックスの項目は出ない", () => {
  open(sampleTree, null);
  expect(rows()).toEqual(["home-lab 対応待ち 2 ⌘1", "task-mgmt ⌘2", "新しいワークスペース"]);
});

// machine を触っている PC として、2 台分のメニューを開いて描く
function openMachines(machine: MachineView, platform?: Platform) {
  const noop = () => {};
  const onPick = vi.fn();
  function Harness() {
    const [shown, setShown] = useState(true);
    return (
      <WorkspaceMenu
        machines={[
          { machine: sampleLocal, workspaces: sampleTree },
          { machine, workspaces: [sampleTree[0]] },
          { machine: sampleIncompatible, workspaces: [] },
        ]}
        current={sampleTree[0]}
        open={shown}
        onOpenChange={setShown}
        trigger={<button>切り替える</button>}
        onPick={onPick}
        onNew={noop}
        onClose={noop}
        onEditPolicy={noop}
        onOpenPolicy={noop}
        onToggleSpecReview={noop}
        onToggleSandbox={noop}
        onRename={noop}
      />
    );
  }
  renderWithApi(<Harness />, { machine, platform });
  return { user: userEvent.setup(), onPick };
}

const section = (name: string) => within(screen.getByRole("group", { name }));

test("PC が 2 台以上なら PC ごとに分け、番号は通しで付け、同じ名前でも見ている PC の行だけを選んだ印にする", async () => {
  const { user, onPick } = openMachines(sampleWindows);
  expect(section("この PC").getAllByRole("button")).toHaveLength(2);
  const [remote] = section("win-desktop").getAllByRole("button");
  expect(remote.textContent).toContain("⌘3");
  expect(remote.getAttribute("aria-current")).toBe("true");
  expect(section("この PC").getAllByRole("button")[0].getAttribute("aria-current")).toBeNull();
  await user.click(remote);
  await waitFor(() => expect(onPick).toHaveBeenCalledWith(sampleWindows.id, "home-lab"));
});

test("つながっていない PC は、見出しに状態を出し、対応待ちの件数を出さず、操作を選べない", () => {
  openMachines({ ...sampleWindows, state: "offline" });
  const group = section("win-desktop");
  expect(group.getByText("接続できません")).toBeTruthy();
  expect(group.queryByText(/対応待ち/)).toBeNull();
  expect(section("mac-mini").getByText("アップデートが必要です")).toBeTruthy();
  for (const name of ["名前を変更", "方針を編集", "spec の承認: オン", "home-lab を削除"]) {
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  }
  expect(screen.getByRole("button", { name: "新しいワークスペース" })).toHaveProperty("disabled", false);
});

const ownWsl: MachineView = { ...sampleWsl, name: "Ubuntu(WSL)", via: "" };

test.each([
  ["手元の Mac", sampleLocal, "mac", "サンドボックス: オン", true],
  ["手元の Windows", sampleLocal, "windows", "サンドボックスなし", true],
  ["別の PC", sampleWindows, "mac", null, false],
  ["手元の Windows から自分の WSL", ownWsl, "windows", "サンドボックス: オン", false],
  ["手元の Windows から、別の PC の中の WSL", sampleWsl, "windows", null, false],
  ["手元の Windows から別の PC", sampleWindows, "windows", null, false],
] as const)("%s では、サンドボックスの項目と「方針を開く」を出し分ける", (_, machine, platform, sandbox, policy) => {
  openMachines(machine, platform);
  const items = screen.queryAllByRole("button", { name: /^サンドボックス/ }).map((b) => b.textContent);
  expect(items).toEqual(sandbox === null ? [] : [sandbox]);
  expect(screen.queryByRole("button", { name: "方針を開く" }) !== null).toBe(policy);
});
