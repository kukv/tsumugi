import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { IconButton } from "./IconButton";

type Tone = "info" | "warning" | "danger";

type Props = {
  tone?: Tone;
  children: ReactNode;
  // 右に置く操作(ボタンなど)
  action?: ReactNode;
  // 渡すと「閉じる」を出す
  onDismiss?: () => void;
};

const tones = {
  info: "border-line bg-surface-2 text-ink",
  warning: "border-waiting/40 bg-surface-2 text-ink",
  danger: "border-danger/40 bg-danger-soft text-danger",
};

const icons = {
  info: <Info aria-hidden="true" className="size-4 text-ink-sub" strokeWidth={1.8} />,
  warning: <TriangleAlert aria-hidden="true" className="size-4 text-waiting" strokeWidth={1.8} />,
  danger: <CircleAlert aria-hidden="true" className="size-4 text-danger" strokeWidth={1.8} />,
};

// 横長の知らせ(起動時の警告、通知)。読み上げの範囲(role="status" など)は置く側が決める
export function Banner({ tone = "info", children, action, onDismiss }: Props) {
  return (
    <div className={cx("flex items-center gap-2 rounded-card border px-3 py-2 text-ui", tones[tone])}>
      <span className="shrink-0 self-start pt-0.5">{icons[tone]}</span>
      <div className="min-w-0 flex-1">{children}</div>
      {action}
      {onDismiss && (
        <IconButton
          size="sm"
          label="閉じる"
          onClick={onDismiss}
          icon={<X aria-hidden="true" className="size-3.5" strokeWidth={2} />}
        />
      )}
    </div>
  );
}
