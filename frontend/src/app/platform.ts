// 画面を出している OS。ショートカットの修飾キーと、上端の余白が変わる
export type Platform = "mac" | "windows";

// User-Agent で決める。分からなければ mac とする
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
