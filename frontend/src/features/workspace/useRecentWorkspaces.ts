import { useCallback, useState } from "react";

const KEY = "tsumugi.recentWorkspaces";

function load(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function save(names: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(names));
  } catch {
    // 保存できなくても、この起動の間は state で動く
  }
}

// 最近開いたワークスペースの名前(新しい順)。localStorage に残す
export function useRecentWorkspaces() {
  const [recent, setRecent] = useState<string[]>(load);

  const update = useCallback((next: (prev: string[]) => string[]) => {
    setRecent((prev) => {
      const n = next(prev);
      save(n);
      return n;
    });
  }, []);

  const touch = useCallback((name: string) => update((p) => [name, ...p.filter((x) => x !== name)]), [update]);
  const forget = useCallback((name: string) => update((p) => p.filter((x) => x !== name)), [update]);

  return { recent, touch, forget };
}
