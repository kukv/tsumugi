import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { advance } from "../testing/advance";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Popover, PopoverItem } from "./Popover";

afterEach(() => vi.useRealTimers());

type Props = { open?: boolean; holdFocus?: boolean; disabled?: boolean };

// 答えるまで閉じられない形と、その後ろの入力欄
function Blocking({ open = true, holdFocus = false, disabled = false }: Props) {
  return (
    <>
      <input aria-label="後ろの欄" />
      {open && (
        <Dialog
          blocking={{ holdFocus }}
          title="確かめ"
          footer={
            <>
              <Button variant="secondary" disabled={disabled}>
                いいえ
              </Button>
              <Button variant="primary" disabled={disabled}>
                はい
              </Button>
            </>
          }
        >
          <p>本文の文</p>
        </Dialog>
      )}
    </>
  );
}

const frame = () => screen.getByRole("alertdialog");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
// userEvent.tab は、止められなければ自分でフォーカスを移す。自前で回していることは keydown だけで確かめる
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey });

test("alertdialog として題と本文を伝え、「閉じる」を出さない", async () => {
  render(<Blocking />);
  const dialog = await screen.findByRole("alertdialog", { name: "確かめ" });
  const describedBy = dialog.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(describedBy)?.textContent).toBe("本文の文");
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(dialog));
});

test("Tab は自分で、押せるボタンの間を回す。Shift+Tab は逆", async () => {
  render(<Blocking />);
  await waitFor(() => expect(document.activeElement).toBe(frame()));
  const order = (shiftKey: boolean) =>
    [1, 2, 3].map(() => {
      // 既定の動きは止める
      expect(tab(shiftKey)).toBe(false);
      return document.activeElement?.textContent;
    });
  expect(order(false)).toEqual(["いいえ", "はい", "いいえ"]);
  act(() => frame().focus());
  expect(order(true)).toEqual(["はい", "いいえ", "はい"]);
});

test("Tab の押しっぱなしでは、移らない", async () => {
  render(<Blocking />);
  await waitFor(() => expect(document.activeElement).toBe(frame()));
  tab();
  tab();
  // 端のボタンで繰り返しても、既定の動きを止め、Radix の折り返しも効かせない
  for (const shiftKey of [false, true]) {
    expect(fireEvent.keyDown(button("はい"), { key: "Tab", shiftKey, repeat: true })).toBe(false);
    expect(document.activeElement).toBe(button("はい"));
  }
});

test("押せるボタンが無ければ、Tab は枠に留める", async () => {
  render(<Blocking disabled />);
  await waitFor(() => expect(document.activeElement).toBe(frame()));
  expect(tab()).toBe(false);
  expect(tab(true)).toBe(false);
  expect(document.activeElement).toBe(frame());
});

test("フォーカスのあるボタンが押せなくなったら、枠へ戻す", async () => {
  const { rerender } = render(<Blocking />);
  await waitFor(() => expect(document.activeElement).toBe(frame()));
  tab();
  expect(document.activeElement).toBe(button("いいえ"));
  rerender(<Blocking disabled />);
  expect(document.activeElement).toBe(frame());
});

test("holdFocus の間はフォーカスを移さず、外れたら枠へ移す。閉じたら元の欄に戻す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { rerender } = render(<Blocking open={false} />);
  const input = screen.getByRole("textbox", { name: "後ろの欄" });
  act(() => input.focus());
  rerender(<Blocking holdFocus />);
  await screen.findByRole("alertdialog");
  await advance(10);
  expect(document.activeElement).toBe(input);
  rerender(<Blocking />);
  expect(document.activeElement).toBe(frame());
  rerender(<Blocking open={false} />);
  await waitFor(() => expect(document.activeElement).toBe(input));
});

test("メニューは、フォーカスが手前の確かめへ移っても閉じず、確かめが消えるとメニューの中に戻る", async () => {
  const user = userEvent.setup();
  const ui = (open: boolean) => (
    <>
      <Popover label="操作" width={200} trigger={<button type="button">メニュー</button>}>
        <PopoverItem onSelect={() => {}}>項目</PopoverItem>
      </Popover>
      <Blocking open={open} />
    </>
  );
  const { rerender } = render(ui(false));
  await user.click(button("メニュー"));
  act(() => button("項目").focus());
  rerender(ui(true));
  await waitFor(() => expect(document.activeElement).toBe(frame()));
  rerender(ui(false));
  await waitFor(() => expect(document.activeElement).toBe(button("項目")));
  expect(screen.getByRole("dialog", { name: "操作" })).toBeTruthy();
});
