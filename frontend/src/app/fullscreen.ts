import { Events, Window } from "@wailsio/runtime";

// 窓の全画面の出入りを購読し、やめる関数を返す。始めに今の状態を 1 度渡す
export type ConnectFullscreen = (onChange: (fullscreen: boolean) => void) => () => void;

// Go(main.go)が全画面の出入りで出す window:fullscreen を受ける
export const connectWailsFullscreen: ConnectFullscreen = (onChange) => {
  Window.IsFullscreen().then(onChange, () => {});
  return Events.On("window:fullscreen", (e) => onChange(e.data === true));
};

// 購読しない(テストと Storybook 向け)。いつも全画面でない
export const noFullscreen: ConnectFullscreen = () => () => {};
