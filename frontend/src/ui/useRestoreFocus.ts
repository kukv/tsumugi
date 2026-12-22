import { useRef } from "react";

// Radix Dialog は Trigger を使わない制御モードだと閉じたときにフォーカスを戻さない。
// 開く直前にフォーカスしていた要素を覚えておき、閉じたら戻す。
export function useRestoreFocus() {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // 開いた直後は最初のボタンでなく dialog 自体にフォーカスし、リングは Tab を押してから出す
      event.preventDefault();
      if (event.target instanceof HTMLElement) {
        // data-autofocus の入力欄があればそこへ、無ければ dialog 自体へ
        const target = event.target.querySelector<HTMLElement>("[data-autofocus]") ?? event.target;
        target.focus();
      }
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      // 開いた元がもう無い(閉じたタスクの行のボタンなど)ときは、どこにも無くならないよう画面の本体へ移す
      const target = previous.current?.isConnected ? previous.current : document.querySelector<HTMLElement>("main");
      target?.focus();
    },
  };
}
