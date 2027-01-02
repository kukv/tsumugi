import { useEffect } from "react";
import type { WorkspaceView } from "../api/client";
import { shortcutCount } from "../features/workspace/workspaceOrder";
import { isComposing } from "../ui/keys";
import { useApp } from "./AppProviders";
import { isModShortcut } from "./platform";

type Shortcuts = {
  // ダイアログや、ワークスペースのメニューのほかのメニューを開いているか
  busy: boolean;
  // どれかのメニューを開いているか
  menuOpen: boolean;
  workspaces: WorkspaceView[];
  onToggleSidebar: () => void;
  onFocusFilter: () => void;
  onPickWorkspace: (name: string) => void;
};

// (以下の ⌘ は、Windows では Ctrl)
// ⌘⇧S で一覧の開閉、⌘O で一覧の絞り込み、⌘1〜⌘5 でツリーの順のワークスペースへ。入力欄にいても効く。
// ダイアログやメニューを開いているあいだは、その上に別のものを重ねないよう何もしない。
// ワークスペースのメニューだけは、行に出している ⌘1〜⌘5 と、絞り込みへ移る ⌘O を受ける
export function useShortcuts({
  busy,
  menuOpen,
  workspaces,
  onToggleSidebar,
  onFocusFilter,
  onPickWorkspace,
}: Shortcuts): void {
  const { platform } = useApp();
  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isModShortcut(e, platform)) return;
      if (isComposing(e)) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        // メニューの戻り先のボタンが消えるので、メニューを開いたまま一覧は開閉しない
        if (key !== "s" || menuOpen) return;
        onToggleSidebar();
      } else if (key === "o") {
        if (workspaces.length > 0) onFocusFilter();
      } else {
        const target = /^\d$/.test(key) && Number(key) <= shortcutCount ? workspaces[Number(key) - 1] : undefined;
        if (!target) return;
        onPickWorkspace(target.name);
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, menuOpen, workspaces, onToggleSidebar, onFocusFilter, onPickWorkspace, platform]);
}
