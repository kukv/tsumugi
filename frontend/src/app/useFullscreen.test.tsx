import { act, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderWithApi } from "../testing/render";
import type { ConnectFullscreen } from "./fullscreen";
import { useFullscreen } from "./useFullscreen";

function Probe() {
  return <p>{useFullscreen() ? "全画面" : "窓"}</p>;
}

test("全画面の出入りに合わせて変わり、外すと購読をやめる", () => {
  let notify: (fullscreen: boolean) => void = () => {};
  const off = vi.fn();
  const fullscreen: ConnectFullscreen = (onChange) => {
    notify = onChange;
    return off;
  };
  const { unmount } = renderWithApi(<Probe />, { fullscreen });

  expect(screen.getByText("窓")).toBeTruthy();
  act(() => notify(true));
  expect(screen.getByText("全画面")).toBeTruthy();
  act(() => notify(false));
  expect(screen.getByText("窓")).toBeTruthy();

  unmount();
  expect(off).toHaveBeenCalledOnce();
});
