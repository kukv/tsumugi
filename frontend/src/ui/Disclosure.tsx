import { type ReactNode, useId, useState } from "react";

type Props = {
  // たたんでいても見える 1 行
  summary: ReactNode;
  children: ReactNode;
};

// たためる枠。初めはたたんでおき、見出しの行を押すと開く
export function Disclosure({ summary, children }: Props) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  return (
    <div className="rounded-card border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="flex h-[38px] w-full min-w-0 items-center gap-2 rounded-card px-3 text-left text-ui text-ink-sub hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
      >
        <span aria-hidden="true" className="w-3 shrink-0 text-2xs text-idle">
          {open ? "▼" : "▶"}
        </span>
        {summary}
      </button>
      {open && (
        <div id={contentId} className="px-3 pt-0.5 pb-2.5 pl-8">
          {children}
        </div>
      )}
    </div>
  );
}
