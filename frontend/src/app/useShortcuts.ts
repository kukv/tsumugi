import { useEffect } from "react";
import type { MachineWorkspaces } from "../features/workspace/useTree";
import { shortcutCount } from "../features/workspace/WorkspaceMenu";
import { isComposing } from "../ui/keys";
import { useApp } from "./AppProviders";
import { isModShortcut } from "./platform";

type Shortcuts = {
  // ダイアログや、ワークスペースのメニューのほかのメニューを開いているか
  busy: boolean;
  // どれかのメニューを開いているか
  menuOpen: boolean;
  machines: MachineWorkspaces[];
  // ワークスペースのメニューを出すボタンがあるか
  hasSwitcher: boolean;
  onToggleSidebar: () => void;
  onToggleSwitcher: () => void;
  onPickWorkspace: (machine: string, name: string) => void;
};

// (以下の ⌘ は、Windows では Ctrl)
// ⌘⇧S でサイドバーの開閉、⌘O でワークスペースのメニュー、⌘1〜⌘5 でメニューの順のワークスペースへ。入力欄にいても効く。
// ダイアログやメニューを開いているあいだは、その上に別のものを重ねないよう何もしない。
// ワークスペースのメニューだけは、行に出している ⌘1〜⌘5 と、閉じる ⌘O を受ける
export function useShortcuts({
  busy,
  menuOpen,
  machines,
  hasSwitcher,
  onToggleSidebar,
  onToggleSwitcher,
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
        // メニューの戻り先のボタンが消えるので、メニューを開いたままサイドバーは開閉しない
        if (key !== "s" || menuOpen) return;
        onToggleSidebar();
      } else if (key === "o") {
        if (hasSwitcher) onToggleSwitcher();
      } else {
        const targets = machines.flatMap((m) => m.workspaces.map((w) => ({ machine: m.machine.id, name: w.name })));
        const target = /^\d$/.test(key) && Number(key) <= shortcutCount ? targets[Number(key) - 1] : undefined;
        if (!target) return;
        onPickWorkspace(target.machine, target.name);
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, menuOpen, machines, hasSwitcher, onToggleSidebar, onToggleSwitcher, onPickWorkspace, platform]);
}
