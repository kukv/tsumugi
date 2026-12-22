import type { LucideIcon } from "lucide-react";
import { type ButtonHTMLAttributes, type CSSProperties, forwardRef } from "react";
import { cx } from "./cx";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: LucideIcon;
  label: string;
  // ショートカット。触れたときの説明にだけ出す
  hint?: string;
  badge?: number;
  pressed?: boolean;
};

const noDrag = { "--wails-draggable": "no-drag" } as CSSProperties;

// 窓の上端のボタン(28px、枠なし、触れると地が付く)。ref と残りの属性は、Popover の trigger(Radix の asChild)が使う
export const BarButton = forwardRef<HTMLButtonElement, Props>(function BarButton(
  { icon: Icon, label, hint, badge = 0, pressed, style, className, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      style={{ ...noDrag, ...style }}
      aria-label={badge > 0 ? `${label} ${badge} 件` : label}
      aria-pressed={pressed}
      title={hint ? `${label} ${hint}` : label}
      className={cx(
        "relative flex size-7 shrink-0 items-center justify-center rounded-control text-ink-sub outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent-ink disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-[17px]" strokeWidth={1.7} />
      {badge > 0 && (
        <span className="absolute -top-0.5 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-waiting px-1 text-[10px] leading-none font-bold text-ground">
          {badge}
        </span>
      )}
    </button>
  );
});
