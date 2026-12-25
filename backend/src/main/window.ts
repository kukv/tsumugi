// メインの窓の設定。
// 窓の地の色は、Electrobun の窓の設定に地の色が無いので付けない(画面の CSS の地の色で塗る)。
// windows は Windows で動いているか(config.isWindows())。
export function mainWindowOptions(windows: boolean): {
  title: string;
  url: string;
  frame: { width: number; height: number; x: number; y: number };
  titleBarStyle: "hiddenInset" | "default";
  trafficLightOffset: { x: number; y: number };
} {
  return {
    title: "tsumugi",
    url: "views://mainview/index.html",
    frame: { width: 1280, height: 800, x: 200, y: 100 },
    // macOS はタイトルバーを隠して信号ボタンは残す。
    // Windows はタイトルバーを隠すと閉じる・最大化・最小化のボタンごと消えるので、標準のタイトルバーを残す
    titleBarStyle: windows ? "default" : "hiddenInset",
    // 信号ボタンは左端を 20、中心を上端から 28 に置くのを目安にする(前の版の位置)。
    // Electrobun の trafficLightOffset は、OS が決めた既定の位置に足す量(nativeWrapper.mm の applyTrafficLightOffset)。
    // 実機(macOS 27)では { x: 15, y: 15 } で左端が 24、中心が上端から 30 だった(2026-12-25)。既定の位置は左端 9、上端 8。
    // そこから、左端 20・中心 28(ボタンの高さ 14)になる量を足した { x: 11, y: 13 } はまだ低く見えたので、
    // 実機で上端のボタンの列と揃うまで 2 上げた(2026-12-25、利用者が確かめた)
    trafficLightOffset: { x: 11, y: 11 },
  };
}
