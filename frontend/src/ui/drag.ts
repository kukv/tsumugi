import type { CSSProperties } from "react";

// 窓をつかんで動かす所と、その中でつかまない所(ボタンなど)の style。
// Wails 版は --wails-draggable、Electrobun 版は --electrobun-app-region を読む。段階 8 で Wails 版を外すまで、Wails 版のビルドとテストでは両方を持つ。
// Electrobun 版(mode = electrobun)は --electrobun-app-region だけにする。Electrobun 版にも @wailsio/runtime が束ねられ、
// その drag.js が --wails-draggable を見て、窓を動かしたあとのクリックを抑えたり、"wails:drag" を送ったりするため
const wails = import.meta.env.MODE !== "electrobun";

export const drag = { ...(wails && { "--wails-draggable": "drag" }), "--electrobun-app-region": "drag" } as CSSProperties;
export const noDrag = { ...(wails && { "--wails-draggable": "no-drag" }), "--electrobun-app-region": "no-drag" } as CSSProperties;
