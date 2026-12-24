// メインの窓の設定。
export function mainWindowOptions(): {
  title: string;
  url: string;
  frame: { width: number; height: number; x: number; y: number };
  titleBarStyle: "hidden" | "hiddenInset";
} {
  return {
    title: "tsumugi",
    url: "views://mainview/electrobun.html",
    frame: { width: 1280, height: 800, x: 200, y: 100 },
    // Go 版(MacTitleBarHidden)と同じく、タイトルバーは隠して信号ボタンは残す
    titleBarStyle: "hiddenInset",
  };
}
