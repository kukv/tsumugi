import { useCallback, useEffect, useState } from "react";

const key = "tsumugi.collapsed";

function load(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((k) => typeof k === "string") : [];
  } catch {
    // 壊れているか、localStorage を使えない
    return [];
  }
}

function save(collapsed: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(collapsed));
  } catch {
    // 保存できなくても、起動しているあいだは state で動く
  }
}

// 一覧のたたみ方。キーは ws:<name>、group:<id>、ungrouped:<name>。初めは全部開く
export function useCollapsed() {
  const [collapsed, setCollapsed] = useState<string[]>(load);
  useEffect(() => save(collapsed), [collapsed]);
  const isCollapsed = useCallback((k: string) => collapsed.includes(k), [collapsed]);
  const toggle = useCallback(
    (k: string) => setCollapsed((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k])),
    [],
  );
  const expand = useCallback(
    (k: string) => setCollapsed((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : prev)),
    [],
  );
  return { isCollapsed, toggle, expand };
}
