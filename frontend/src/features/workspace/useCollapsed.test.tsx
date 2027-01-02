import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { useCollapsed } from "./useCollapsed";

beforeEach(() => localStorage.clear());

test("初めは全部開き、開閉は描き直しても残る", () => {
  const first = renderHook(() => useCollapsed());
  expect(first.result.current.isCollapsed("ws:a")).toBe(false);
  act(() => first.result.current.toggle("ws:a"));
  act(() => first.result.current.toggle("group:g"));
  first.unmount();

  const { result } = renderHook(() => useCollapsed());
  expect(result.current.isCollapsed("ws:a")).toBe(true);
  act(() => result.current.expand("ws:a"));
  expect(result.current.isCollapsed("ws:a")).toBe(false);
  expect(result.current.isCollapsed("group:g")).toBe(true);
});

test.each(["{", '{"ws:a":true}', "null"])("壊れた保存値(%s)では全部開いている", (raw) => {
  localStorage.setItem("tsumugi.collapsed", raw);
  const { result } = renderHook(() => useCollapsed());
  expect(result.current.isCollapsed("ws:a")).toBe(false);
});
