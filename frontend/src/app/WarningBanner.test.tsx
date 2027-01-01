import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { WarningBanner } from "./WarningBanner";

afterEach(() => {
  vi.useRealTimers();
});

test("あとから足された警告も出し、しばらくしたら取り直すのをやめる", async () => {
  vi.useFakeTimers();
  const list = ["claude の警告"];
  const warnings = vi.fn(async () => [...list]);
  renderWithApi(<WarningBanner />, { api: fakeApi({ warnings }) });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByText("claude の警告")).toBeTruthy();

  list.push("Codex にログインしていません");
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByText("Codex にログインしていません")).toBeTruthy();

  await act(() => vi.advanceTimersByTimeAsync(60_000));
  const { length } = warnings.mock.calls;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(warnings).toHaveBeenCalledTimes(length);
});
