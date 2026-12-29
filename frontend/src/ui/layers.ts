import { useEffect } from "react";

// Radix は、あとから開いた層(ダイアログ、シート、メニュー)を手前とみなす。
// いつも一番手前に要るものが出し直せるように、開いたことを知らせる
const listeners = new Set<() => void>();

export function notifyLayerOpened(): void {
  listeners.forEach((listener) => listener());
}

// ダイアログ、シート、メニューが開いて、フォーカスを受け取ったあとに呼ぶ。listener は描き直しで変えない
export function useLayerOpened(listener: () => void): void {
  useEffect(() => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [listener]);
}
