import type { ReactNode } from "react";

// 時系列の項目で共通に使う部品

// 時刻(RFC 3339)を「10:43」にする
export function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

// 左の発言の吹き出しに左端をそろえる(頭文字の 26px と間の 12px)
export function Inset({ children }: { children: ReactNode }) {
  return <div className="ml-[38px]">{children}</div>;
}

// Divider は、会話の流れの区切り(圧縮、クリア)を線と 1 行の文で出す。
export function Divider({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-3 text-xs text-ink-sub before:h-px before:min-w-4 before:flex-1 before:bg-line after:h-px after:min-w-4 after:flex-1 after:bg-line">
      {children}
    </p>
  );
}

// 別の PC から届いた発言(via のある項目)の書き手。送った PC の名前は相手が決めるので、書き手にはしない
export const viaAuthor = "別の PC から";
