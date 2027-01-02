import { fireEvent, render, screen } from "@testing-library/react";
import { Inbox, ListTodo } from "lucide-react";
import { expect, test, vi } from "vitest";
import { Rail, type RailItem } from "./Rail";

const items: RailItem[] = [
  { view: "tasks", label: "タスク", icon: ListTodo },
  { view: "waiting", label: "対応待ち", icon: Inbox, badge: 2 },
];

function renderRail(remote?: number) {
  const handlers = { onSelect: vi.fn(), onSettings: vi.fn(), onOpen: vi.fn() };
  render(
    <Rail
      items={items}
      current="tasks"
      lowered
      divided
      onSelect={handlers.onSelect}
      onSettings={handlers.onSettings}
      remote={remote === undefined ? undefined : { connected: remote, onOpen: handlers.onOpen }}
    />,
  );
  return handlers;
}

const button = (name: string) => screen.getByRole("button", { name });

test("今出している項目を押した状態にし、件数を名前に入れる", () => {
  const { onSelect } = renderRail();
  expect(button("タスク").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("対応待ち 2 件"));
  expect(onSelect).toHaveBeenCalledWith("waiting");
});

test("「設定」と「リモート」は一覧を切り替えず、押したボタンにフォーカスを当てる", () => {
  const { onSettings, onOpen, onSelect } = renderRail(0);
  fireEvent.click(button("設定"));
  expect(document.activeElement).toBe(button("設定"));
  fireEvent.click(button("リモート接続"));
  expect(document.activeElement).toBe(button("リモート接続"));
  expect(onSettings).toHaveBeenCalled();
  expect(onOpen).toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
});

test.each([
  [0, "リモート接続"],
  [1, "リモート接続 接続中"],
  [2, "リモート接続 2 台接続中"],
])("つながっている相手が %i 台なら、名前に「%s」と出す", (connected, name) => {
  renderRail(connected);
  expect(button(name)).toBeTruthy();
});

test("リモート接続を渡さなければ出さない", () => {
  renderRail();
  expect(screen.queryByRole("button", { name: /^リモート接続/ })).toBeNull();
});
