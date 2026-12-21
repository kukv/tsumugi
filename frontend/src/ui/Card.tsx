import type { ReactNode } from "react";
import { cx } from "./cx";

const tones = {
  default: "border-line bg-surface",
  // 返事を待っているもの(許可確認)
  warning: "border-waiting/50 bg-waiting-soft",
};

// 枠で囲んだ面。中の並びは置く側が決める
export function Card({ tone = "default", children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <div className={cx("rounded-card border px-3.5 py-3", tones[tone])}>{children}</div>;
}
