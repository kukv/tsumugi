import { type ReactNode, useId, useState } from "react";
import { cx } from "./cx";

type Props = {
  // たたんでいても見える 1 行
  summary: ReactNode;
  children: ReactNode;
  // 枠と地を外して低くする。会話の中で、発言より弱く見せるもの(作業のまとまり)に使う
  quiet?: boolean;
  // 中身を字下げせず、幅いっぱいに出す。狭い欄にカードを並べるときに使う
  flush?: boolean;
  // 中身が描き直されても開閉を残したいときに、置き場所の側で持つ
  open?: boolean;
  onOpenChange?: () => void;
};

// たためる枠。初めはたたんでおき、見出しの行を押すと開く
export function Disclosure({ summary, children, quiet = false, flush = false, open: held, onOpenChange }: Props) {
  const [own, setOwn] = useState(false);
  const open = held ?? own;
  const contentId = useId();
  return (
    <div className={cx(!quiet && "rounded-card border border-line bg-surface")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        onClick={onOpenChange ?? (() => setOwn((v) => !v))}
        className={cx(
          "flex w-full min-w-0 items-center gap-2 text-left text-ink-sub hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
          quiet ? "h-7 rounded-control px-1 text-xs" : "h-[38px] rounded-card px-3 text-ui",
        )}
      >
        <span aria-hidden="true" className="w-3 shrink-0 text-2xs text-idle">
          {open ? "▼" : "▶"}
        </span>
        {summary}
      </button>
      {open && (
        <div id={contentId} className={flush ? "pt-1" : "px-3 pt-0.5 pb-2.5 pl-8"}>
          {children}
        </div>
      )}
    </div>
  );
}
