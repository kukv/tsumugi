import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import { cx } from "./cx";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  label: string;
  icon: ReactNode;
};

// 枠の無い 26px のボタン(閉じる など)。
// React 18 は関数の部品の ref を props で渡さないので forwardRef で受ける(フォーカスを移す側と、Radix の asChild が使う)
export const IconButton = forwardRef<HTMLButtonElement, Props>(function IconButton(
  { label, icon, type = "button", className, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-label={label}
      className={cx(
        "inline-flex size-[26px] shrink-0 items-center justify-center rounded-control text-ink-sub hover:bg-ink/8 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      {icon}
    </button>
  );
});
