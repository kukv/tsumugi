import { Events, Window } from "@wailsio/runtime";
import { useEffect, useState } from "react";
import { useApp } from "./AppProviders";

// 画面の上端の組み方を変える窓の状態。covered は、全画面で macOS の帯が画面の上端を隠している高さ(px)
export type WindowFrame = { fullscreen: boolean; covered: number };

// 変わった分を知らせ始め、やめる関数を返す
export type ConnectWindowFrame = (onChange: (change: Partial<WindowFrame>) => void) => () => void;

export const connectWailsWindow: ConnectWindowFrame = (onChange) => {
  // 全画面の出入りでは画面の大きさが必ず変わるので、そのたびに調べる
  const checkFullscreen = () => {
    Window.IsFullscreen().then(
      (fullscreen) => onChange({ fullscreen }),
      // 調べられないときは前の値のままにする(上端の詰め方が変わらないだけ)
      () => {},
    );
  };
  checkFullscreen();
  window.addEventListener("resize", checkFullscreen);
  // 帯の出入りは画面からは分からないので、Go(main.go)が知らせる
  const offCovered = Events.On("window:covered", (e) => onChange({ covered: Number(e.data) || 0 }));
  return () => {
    window.removeEventListener("resize", checkFullscreen);
    offCovered();
  };
};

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
