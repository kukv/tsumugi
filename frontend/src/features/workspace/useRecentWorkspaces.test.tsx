import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useRecentWorkspaces } from "./useRecentWorkspaces";

const KEY = "tsumugi.recentWorkspaces";

describe("useRecentWorkspaces", () => {
  beforeEach(() => localStorage.clear());

  it("読めない値のときは空", () => {
    localStorage.setItem(KEY, "{");
    const { result } = renderHook(() => useRecentWorkspaces());
    expect(result.current.recent).toEqual([]);
  });

  it("配列でないときは空", () => {
    localStorage.setItem(KEY, '{"a":1}');
    const { result } = renderHook(() => useRecentWorkspaces());
    expect(result.current.recent).toEqual([]);
  });

  it("touch は先頭に移し、forget は外す。保存され、再マウントでも残る", () => {
    const { result, unmount } = renderHook(() => useRecentWorkspaces());
    act(() => result.current.touch("a"));
    act(() => result.current.touch("b"));
    act(() => result.current.touch("a"));
    expect(result.current.recent).toEqual(["a", "b"]);
    act(() => result.current.forget("a"));
    expect(result.current.recent).toEqual(["b"]);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "")).toEqual(["b"]);
    unmount();
    const again = renderHook(() => useRecentWorkspaces());
    expect(again.result.current.recent).toEqual(["b"]);
  });
});
