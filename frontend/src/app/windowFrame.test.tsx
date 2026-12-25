import { act, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderWithApi } from "../testing/render";
import { type ConnectWindowFrame, useWindowFrame, type WindowFrame } from "./windowFrame";

function Probe() {
  const { fullscreen, covered } = useWindowFrame();
  return <p>{`${fullscreen} ${covered}`}</p>;
}

test("窓の形は、届いた分だけを書き換え、画面を外すと購読をやめる", () => {
  let emit: (change: Partial<WindowFrame>) => void = () => {};
  const off = vi.fn();
  const windowFrame: ConnectWindowFrame = (onChange) => {
    emit = onChange;
    return off;
  };
  const { unmount } = renderWithApi(<Probe />, { windowFrame });
  expect(screen.getByText("false 0")).toBeTruthy();

  act(() => emit({ fullscreen: true }));
  act(() => emit({ covered: 60 }));
  expect(screen.getByText("true 60")).toBeTruthy();
  act(() => emit({ covered: 0 }));
  expect(screen.getByText("true 0")).toBeTruthy();

  expect(off).not.toHaveBeenCalled();
  unmount();
  expect(off).toHaveBeenCalledOnce();
});

test("帯を出したまま全画面を抜けたら、隠れる高さを 0 に戻し、次の全画面へ持ち越さない", () => {
  let emit: (change: Partial<WindowFrame>) => void = () => {};
  renderWithApi(<Probe />, {
    windowFrame: (onChange) => {
      emit = onChange;
      return () => {};
    },
  });
  act(() => emit({ fullscreen: true }));
  act(() => emit({ covered: 60 }));
  act(() => emit({ fullscreen: false }));
  expect(screen.getByText("false 0")).toBeTruthy();
  act(() => emit({ fullscreen: true }));
  expect(screen.getByText("true 0")).toBeTruthy();
});
