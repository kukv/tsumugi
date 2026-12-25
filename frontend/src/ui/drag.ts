import type { CSSProperties } from "react";

// 窓をつかんで動かす所と、その中でつかまない所(ボタンなど)の style。Electrobun は --electrobun-app-region を読む
export const drag = { "--electrobun-app-region": "drag" } as CSSProperties;
export const noDrag = { "--electrobun-app-region": "no-drag" } as CSSProperties;
