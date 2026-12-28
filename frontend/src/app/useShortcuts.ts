import { useEffect } from "react";
import type { WorkspaceView } from "../api/client";
import { shortcutCount } from "../features/workspace/WorkspaceMenu";
import { useApp } from "./AppProviders";
import { isModShortcut } from "./platform";

type Shortcuts = {
  // ダイアログや、ワークスペースのメニューのほかのメニューを開いているか
  busy: boolean;
  // どれかのメニューを開いているか
  menuOpen: boolean;
  workspaces: WorkspaceView[];
  onToggleSidebar: () => void;
  onToggleSwitcher: () => void;
  onPickWorkspace: (name: string) => void;
};

// (以下の ⌘ は、Windows では Ctrl)
// ⌘⇧S でサイドバーの開閉、⌘O でワークスペースのメニュー、⌘1〜⌘5 でツリーの順のワークスペースへ。入力欄にいても効く。
// ダイアログやメニューを開いているあいだは、その上に別のものを重ねないよう何もしない。
// ワークスペースのメニューだけは、行に出している ⌘1〜⌘5 と、閉じる ⌘O を受ける
export function useShortcuts({
  busy,
  menuOpen,
  workspaces,
  onToggleSidebar,
  onToggleSwitcher,
  onPickWorkspace,
}: Shortcuts): void {
  const { platform } = useApp();
  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isModShortcut(e, platform)) return;
      // 変換中のキーでは動かない(Safari は isComposing が偽で keyCode 229)
      if (e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        // メニューの戻り先のボタンが消えるので、メニューを開いたままサイドバーは開閉しない
        if (key !== "s" || menuOpen) return;
        onToggleSidebar();
      } else if (key === "o") {
        // ワークスペースが無ければ、メニューを出すボタンも無い
        if (workspaces.length > 0) onToggleSwitcher();
      } else {
        const target = /^\d$/.test(key) && Number(key) <= shortcutCount ? workspaces[Number(key) - 1] : undefined;
        if (!target) return;
        onPickWorkspace(target.name);
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, menuOpen, workspaces, onToggleSidebar, onToggleSwitcher, onPickWorkspace, platform]);
}
