import type { ReactNode } from "react";
import { cx } from "./cx";

// TextField と TextArea が共有する入力欄の枠
export function fieldClass(invalid: boolean): string {
  return cx(
    "w-full rounded-control border bg-surface-2 text-ink placeholder:text-ink-sub focus:outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:text-ink-sub",
    invalid
      ? "border-danger focus-visible:ring-danger/20"
      : "border-line focus-visible:border-accent focus-visible:ring-accent/20",
  );
}

export function FieldFrame({
  label,
  htmlFor,
  noteId,
  error,
  hint,
  hideLabel = false,
  children,
}: {
  label: string;
  htmlFor: string;
  noteId: string;
  error?: string;
  hint?: string;
  // 名前を隣に別の形で出しているとき(会話の入力欄など)は、読み上げだけに残す
  hideLabel?: boolean;
  children: ReactNode;
}) {
  const note = error ?? hint;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className={cx("text-xs font-medium text-ink", hideLabel && "sr-only")}>
        {label}
      </label>
      {children}
      {note && (
        <p id={noteId} className={cx("m-0 text-xs", error ? "text-danger" : "text-ink-sub")}>
          {note}
        </p>
      )}
    </div>
  );
}
