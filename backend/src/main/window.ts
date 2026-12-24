// メインの窓の設定。
// Go の地の色 RGB(6,7,15) は、Electrobun の窓の設定に地の色が無いので付けない(画面の CSS の地の色で塗る)。
export function mainWindowOptions(): {
  title: string;
  url: string;
  frame: { width: number; height: number; x: number; y: number };
  titleBarStyle: "hidden" | "hiddenInset";
  trafficLightOffset: { x: number; y: number };
} {
  return {
    title: "tsumugi",
    url: "views://mainview/electrobun.html",
    frame: { width: 1280, height: 800, x: 200, y: 100 },
    // Go 版(MacTitleBarHidden)と同じく、タイトルバーは隠して信号ボタンは残す
    titleBarStyle: "hiddenInset",
    // Go は信号ボタンの左端を 20、中心を上端から 28 に置いた(KeepTrafficLights(20, 28))。
    // trafficLightOffset はボタンの左上の位置とみなし、ボタンの高さ(約 14)の半分を引いて上端を 21 にする(実機で確かめる)
    trafficLightOffset: { x: 20, y: 21 },
  };
}
