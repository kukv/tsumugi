import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { expect, test, vi } from "vitest";
import type { WorkspaceView } from "../api/client";
import { renderWithApi } from "../testing/render";
import { sampleManyWorkspaces, sampleTree } from "../testing/samples";
import type { Platform } from "./platform";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

// メニューを開いて描く
function open(workspaces: WorkspaceView[], current: WorkspaceView = workspaces[0], platform?: Platform) {
  const onPick = vi.fn();
  function Harness() {
    const [shown, setShown] = useState(true);
    return (
      <WorkspaceSwitcher
        workspaces={workspaces}
        current={current}
        open={shown}
        onOpenChange={setShown}
        onPick={onPick}
        buttonRef={createRef<HTMLButtonElement>()}
      />
    );
  }
  renderWithApi(<Harness />, { platform });
  return { user: userEvent.setup(), onPick };
}

const menu = () => screen.getByRole("dialog", { name: "ワークスペース" });
// 並んだ行の読み上げの名前(頭文字の印は除き、続く空白は 1 つに数える)
const rows = () =>
  within(menu())
    .queryAllByRole("button")
    .map((b) => {
      const copy = b.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return copy.textContent?.replace(/\s+/g, " ").trim();
    });

test("ツリーの順に返事待ちの件数と ⌘ の番号を付けて並べ、切り替えのほかは置かない", () => {
  open(sampleTree);
  expect(rows()).toEqual(["home-lab 対応待ち 2 ⌘1", "task-mgmt ⌘2"]);
  expect(
    within(menu())
      .getByRole("button", { name: /^home-lab/ })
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
  expect(rows().slice(0, 2)).toEqual(["home-lab 対応待ち 2 Ctrl+1", "task-mgmt Ctrl+2"]);
});

test("5 個までは絞り込む欄が無い", () => {
  open(sampleManyWorkspaces.slice(0, 5));
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("6 個以上なら絞り込む欄にフォーカスが入り、打つと名前の合う行だけが元の番号のまま残る", async () => {
  const { user } = open(sampleManyWorkspaces.slice(0, 6));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "絞り込み" }));

  await user.keyboard("BLOG");
  expect(rows()).toEqual(["blog ⌘4"]);

  await user.keyboard("x");
  expect(rows()).toEqual([]);
  expect(within(menu()).getByText("見つかりません")).toBeTruthy();
});

test("閉じて開き直すと、絞り込みの文字は空に戻る", async () => {
  const { user } = open(sampleManyWorkspaces.slice(0, 6));
  await user.keyboard("blog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: "ワークスペース home-lab" }));
  expect(screen.getByRole("textbox", { name: "絞り込み" })).toHaveProperty("value", "");
  expect(rows()).toHaveLength(6);
});

test("行と絞り込みは表示名を使い、選ぶときは作ったときの名前を渡す", async () => {
  const renamed = { ...sampleManyWorkspaces[1], title: "仕事" };
  const all = sampleManyWorkspaces.map((w, i) => (i === 1 ? renamed : w));
  const { user, onPick } = open(all, renamed);
  await user.keyboard("仕事");
  expect(rows()).toEqual(["仕事 ⌘2"]);
  await user.click(within(menu()).getByRole("button", { name: /^仕事 ⌘2/ }));
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("task-mgmt"));
});
