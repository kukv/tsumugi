import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  label: string;
  icon: ReactNode;
  // md(32px)は枠付き、sm(26px)は枠なし(閉じる など)
  size?: "sm" | "md";
};

const sizes = {
  sm: "size-[26px] rounded-control text-ink-sub hover:bg-ink/8 hover:text-ink",
  md: "size-8 rounded-control border border-line bg-surface-2 text-ink-sub hover:bg-line hover:text-ink",
};

export function IconButton({ label, icon, size = "md", type = "button", className, ...rest }: Props) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      className={cx(
        "inline-flex shrink-0 items-center justify-center disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        sizes[size],
        className,
      )}
    >
      {icon}
    </button>
  );
}
