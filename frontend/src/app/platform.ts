import { System } from "@wailsio/runtime";

// 画面を出している OS。ショートカットの修飾キーと、上端の余白が変わる
export type Platform = "mac" | "windows";

// 描く前に 1 回だけ調べる。分からなければ mac とする
export async function detectPlatform(): Promise<Platform> {
  try {
    return (await System.Environment()).OS === "windows" ? "windows" : "mac";
  } catch {
    return "mac";
  }
}

// Electrobun の窓には Wails の System が無いので、User-Agent で決める
export function platformFromUserAgent(ua: string): Platform {
  return ua.includes("Windows") ? "windows" : "mac";
}

// ショートカットの修飾キー(mac は ⌘、windows は Ctrl)だけが押されているか。Windows の AltGr は Ctrl+Alt なので Alt は除く
export function isModShortcut(e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }, p: Platform): boolean {
  const [mod, other] = p === "mac" ? [e.metaKey, e.ctrlKey] : [e.ctrlKey, e.metaKey];
  return mod && !other && !e.altKey;
}

// 画面に出すショートカット
export function keyLabel(p: Platform, key: string, shift = false): string {
  if (p === "mac") return `⌘${shift ? "⇧" : ""}${key}`;
  return `Ctrl+${shift ? "Shift+" : ""}${key}`;
}
