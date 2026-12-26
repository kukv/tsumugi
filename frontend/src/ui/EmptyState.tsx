import type { ReactNode } from "react";

// 出すものがまだ無いときの、カードの中央の案内
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      {icon && (
        <span className="mb-2 flex size-14 items-center justify-center rounded-2xl bg-surface-2 text-ink-sub">
          {icon}
        </span>
      )}
      <p className="m-0 text-lg font-semibold text-ink">{title}</p>
      {description !== undefined && <p className="m-0 text-ink-sub">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
