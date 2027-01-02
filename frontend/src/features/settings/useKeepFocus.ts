import { useLayoutEffect } from "react";

// 保存のあいだに押せなくしたボタンや欄からはフォーカスが外れ、Tab が後ろの画面へ出る。外れる前にダイアログの枠へ移す
export function useKeepFocus() {
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused?.matches(":disabled")) focused.closest<HTMLElement>('[role="dialog"]')?.focus();
  });
}
