import type { CSSProperties } from "react";

// 窓をつかんで動かす所と、その中でつかまない所(ボタンなど)の style。
// Wails 版は --wails-draggable、Electrobun 版は --electrobun-app-region を読むので、段階 8 で Wails 版を外すまで両方を持つ
export const drag = { "--wails-draggable": "drag", "--electrobun-app-region": "drag" } as CSSProperties;
export const noDrag = { "--wails-draggable": "no-drag", "--electrobun-app-region": "no-drag" } as CSSProperties;
