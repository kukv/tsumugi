import { useEffect, useState } from "react";
import { useApp } from "./AppProviders";

// 画面の上端の組み方を変える窓の状態。covered は、全画面で macOS の帯が画面の上端を隠している高さ(px)
export type WindowFrame = { fullscreen: boolean; covered: number };

// 変わった分を知らせ始め、やめる関数を返す
export type ConnectWindowFrame = (onChange: (change: Partial<WindowFrame>) => void) => () => void;

// 何も購読しない(テストと Storybook 向け)
export const noopWindow: ConnectWindowFrame = () => () => {};

export function useWindowFrame(): WindowFrame {
  const { windowFrame } = useApp();
  const [frame, setFrame] = useState<WindowFrame>({ fullscreen: false, covered: 0 });
  useEffect(
    () =>
      windowFrame((change) =>
        // 帯を出したまま全画面を抜けると covered の 0 が届かないことがあるので、ここで戻す
        setFrame((prev) => ({ ...prev, ...change, ...(change.fullscreen === false && { covered: 0 }) })),
      ),
    [windowFrame],
  );
  return frame;
}
