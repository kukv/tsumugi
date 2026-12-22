import { Events, Window } from "@wailsio/runtime";
import { act, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderWithApi } from "../testing/render";
import { type ConnectWindowFrame, connectWailsWindow, useWindowFrame, type WindowFrame } from "./windowFrame";

vi.mock("@wailsio/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@wailsio/runtime")>()),
  Events: { On: vi.fn() },
  Window: { IsFullscreen: vi.fn() },
}));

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

test("connectWailsWindow は、全画面かどうかを窓の大きさが変わるたびに調べ、帯の高さを伝える", async () => {
  let covered: (e: { data: unknown }) => void = () => {};
  const off = vi.fn();
  vi.mocked(Events.On).mockImplementation(((name: string, h: (e: { data: unknown }) => void) => {
    if (name === "window:covered") covered = h;
    return off;
  }) as unknown as typeof Events.On);
  vi.mocked(Window.IsFullscreen).mockResolvedValue(false);
  const onChange = vi.fn();

  const disconnect = connectWailsWindow(onChange);
  await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ fullscreen: false }));

  vi.mocked(Window.IsFullscreen).mockResolvedValue(true);
  window.dispatchEvent(new Event("resize"));
  await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ fullscreen: true }));

  covered({ data: 60 });
  expect(onChange).toHaveBeenLastCalledWith({ covered: 60 });

  disconnect();
  expect(off).toHaveBeenCalledOnce();
  vi.mocked(Window.IsFullscreen).mockClear();
  window.dispatchEvent(new Event("resize"));
  expect(Window.IsFullscreen).not.toHaveBeenCalled();
});
