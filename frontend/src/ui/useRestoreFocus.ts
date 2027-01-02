import { useRef } from "react";
import { notifyLayerOpened } from "./layers";

type Options = {
  // 答えるまで閉じられないダイアログ(ui/Dialog の blocking)
  blocking?: boolean;
  // 開いてもフォーカスを移さない。戻り先としては覚える
  holdFocus?: boolean;
};

// Radix Dialog は Trigger を使わない制御モードだと閉じたときにフォーカスを戻さない。
// 開く直前にフォーカスしていた要素を覚えておき、閉じたら戻す。
export function useRestoreFocus({ blocking = false, holdFocus = false }: Options = {}) {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // 開いた直後は最初のボタンでなく dialog 自体にフォーカスし、リングは Tab を押してから出す
      event.preventDefault();
      if (!holdFocus && event.target instanceof HTMLElement) {
        // data-autofocus の入力欄があればそこへ、無ければ dialog 自体へ
        const target = event.target.querySelector<HTMLElement>("[data-autofocus]") ?? event.target;
        target.focus();
      }
      if (!blocking) notifyLayerOpened();
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      // 開いた元がもう無い(閉じたタスクの行のボタンなど)か、押せなくなった(保存中のボタンなど)ときは、
      // どこにも無くならないよう、残っている一番手前のダイアログか画面の本体へ移す
      const origin = previous.current;
      const target =
        origin?.isConnected && !origin.matches(":disabled")
          ? origin
          : (Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).pop() ??
            document.querySelector<HTMLElement>("main"));
      target?.focus();
    },
  };
}
