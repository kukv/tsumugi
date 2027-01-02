import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { advance } from "../testing/advance";
import { BarButton } from "./BarButton";
import { Dialog } from "./Dialog";
import { Popover, PopoverItem } from "./Popover";

afterEach(() => vi.useRealTimers());

test("項目を押すと閉じ、開いたボタンにフォーカスが戻ってから onSelect を呼ぶ", async () => {
  const user = userEvent.setup();
  let focused: Element | null = null;
  const onSelect = vi.fn(() => void (focused = document.activeElement));
  render(
    <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
      <PopoverItem onSelect={onSelect}>閉じる</PopoverItem>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "開く" });
  await user.click(trigger);
  expect(screen.getByRole("dialog", { name: "メニュー" })).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "閉じる" }));

  await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
  expect(focused).toBe(trigger);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Esc で閉じると、フォーカスが戻り、onSelect は呼ばれない", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(
    <Popover label="メニュー" width={240} trigger={<BarButton icon={Ellipsis} label="開く" />}>
      <PopoverItem onSelect={onSelect}>閉じる</PopoverItem>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "開く" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await user.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(onSelect).not.toHaveBeenCalled();
});

test("外を押すと閉じ、onSelect は呼ばれない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  const onSelect = vi.fn();
  render(
    <>
      <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
        <PopoverItem onSelect={onSelect}>閉じる</PopoverItem>
      </Popover>
      <button>外</button>
    </>,
  );
  await user.click(screen.getByRole("button", { name: "開く" }));

  const outside = screen.getByRole("button", { name: "外" });
  await user.click(outside);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 閉じたあとの後片付け(setTimeout)が済んでも、押した先のフォーカスを奪わない
  await advance(20);
  expect(document.activeElement).toBe(outside);
  expect(onSelect).not.toHaveBeenCalled();
});

test("置く側が閉じさせなかった項目は、後で Esc で閉じても呼ばれない", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  let locked = true;
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <Popover
        label="メニュー"
        width={240}
        open={open}
        onOpenChange={(next) => !locked && setOpen(next)}
        trigger={<button>開く</button>}
      >
        <PopoverItem onSelect={onSelect}>閉じる</PopoverItem>
      </Popover>
    );
  }
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("dialog", { name: "メニュー" })).toBeTruthy();

  locked = false;
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "開く" })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
});

test("項目からダイアログを開き、Esc で閉じると、フォーカスがメニューのボタンに戻る", async () => {
  const user = userEvent.setup();
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
          <PopoverItem onSelect={() => setOpen(true)}>タスクを削除</PopoverItem>
        </Popover>
        <Dialog open={open} onOpenChange={setOpen} title="確かめる">
          <p>中身</p>
        </Dialog>
      </>
    );
  }
  render(<Harness />);
  const trigger = screen.getByRole("button", { name: "開く" });
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "タスクを削除" }));
  const dialog = await screen.findByRole("dialog", { name: "確かめる" });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("項目から出した入力欄は、フォーカスを持ち続ける", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  function Harness() {
    const [renaming, setRenaming] = useState(false);
    return (
      <>
        {renaming && <input aria-label="名前" autoFocus />}
        <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
          <PopoverItem onSelect={() => setRenaming(true)}>名前を変える</PopoverItem>
        </Popover>
      </>
    );
  }
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "開く" }));
  await user.click(screen.getByRole("button", { name: "名前を変える" }));

  const input = await screen.findByRole("textbox", { name: "名前" });
  // 後から走るフォーカスの戻し(setTimeout)があれば、ここで奪われる
  await advance(20);
  expect(document.activeElement).toBe(input);
});

test("開くと data-autofocus の欄に、無ければ小窓自体にフォーカスを置く", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
      <PopoverItem onSelect={() => {}}>項目</PopoverItem>
    </Popover>,
  );
  await user.click(screen.getByRole("button", { name: "開く" }));
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "メニュー" }));
  await user.keyboard("{Escape}");

  rerender(
    <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
      <PopoverItem onSelect={() => {}}>項目</PopoverItem>
      <input aria-label="絞り込み" data-autofocus />
    </Popover>,
  );
  await user.click(screen.getByRole("button", { name: "開く" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "絞り込み" }));
});

test("disabled の項目は押しても閉じず、onSelect は呼ばれない", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(
    <Popover label="メニュー" width={240} trigger={<button>開く</button>}>
      <PopoverItem disabled onSelect={onSelect}>
        項目
      </PopoverItem>
    </Popover>,
  );
  await user.click(screen.getByRole("button", { name: "開く" }));
  const item = screen.getByRole("button", { name: "項目" });
  expect(item).toHaveProperty("disabled", true);

  await user.click(item);

  expect(screen.getByRole("dialog", { name: "メニュー" })).toBeTruthy();
  expect(onSelect).not.toHaveBeenCalled();
});
