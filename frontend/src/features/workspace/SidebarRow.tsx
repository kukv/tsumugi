import { Ellipsis } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import { cx } from "../../ui/cx";

// サイドバーの行。手元のタスクと相手のタスクで使う

export const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink focus-visible:ring-inset";

export function Row({
  glyph,
  label,
  labelTitle,
  sub,
  subTitle,
  narrowSub = false,
  tooltip,
  note,
  selected,
  indent = false,
  onClick,
  menu,
  detail,
  detailTitle,
  rowId,
}: {
  glyph: ReactNode;
  label: string;
  // 切れた label を確かめるための title。tooltip があれば要らない
  labelTitle?: string;
  // label の右に薄く添える名前(worktree の名前か、ワークスペースの名前)
  sub?: string;
  subTitle?: string;
  // sub に label より場所を取らせないとき
  narrowSub?: boolean;
  tooltip?: string;
  note: ReactNode;
  selected: boolean;
  indent?: boolean;
  onClick: () => void;
  // 右端の文言に重ねて出すメニュー。行に触れるか、行の中にフォーカスがあるか、開いているあいだ見せる
  menu?: ReactNode;
  // 2 段目に出す、今やっていること。detailTitle は切れる前の全文
  detail?: string;
  detailTitle?: string;
  // 一覧が、この行の見える所まで送るときの目印
  rowId?: string;
}) {
  return (
    <div className="group relative">
      <button
        type="button"
        title={tooltip}
        aria-current={selected ? "true" : undefined}
        onClick={onClick}
        data-row={rowId}
        className={cx(
          "flex w-full flex-wrap items-center gap-x-2 rounded-control pr-2.5 text-left",
          // 2 段目があるときだけ高くする
          detail ? "content-center py-1 [&>span]:min-h-0" : "h-8",
          indent ? "pl-7" : "pl-2",
          // 選んだ行と触れている行の明るい地では、副文字の比が 4.5:1 を割るか余裕が無いので、文字の色まで上げる
          selected
            ? "bg-selected font-medium [--color-ink-sub:var(--color-ink)]"
            : "text-ink/85 group-hover:bg-hover group-hover:[--color-ink-sub:var(--color-ink)]",
          focusRing,
        )}
      >
        {glyph}
        {/* 読み上げの名前が「名前 文言」になるよう間を空ける(flex なので見た目は変わらない) */}
        <span title={labelTitle} className="min-w-0 flex-1 truncate">
          {label}
        </span>{" "}
        {sub && (
          <>
            <span
              title={subTitle}
              className={cx("shrink-0 truncate text-2xs text-ink-sub", narrowSub ? "max-w-16" : "max-w-24")}
            >
              {sub}
            </span>{" "}
          </>
        )}
        <span
          data-note
          className={cx(
            "shrink-0 text-2xs",
            !!menu && "group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-state=open]]:opacity-0",
          )}
        >
          {note}
        </span>
        {detail && (
          <>
            {" "}
            <span title={detailTitle || undefined} className="-mt-1.5 w-full truncate pl-[22px] text-2xs text-ink-sub">
              {detail}
            </span>
          </>
        )}
      </button>
      {menu}
    </div>
  );
}

// 行の右端の文言に重ねて出す、メニューのボタン
export const MenuButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function MenuButton(
  { className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...props}
      className={cx(
        "absolute top-1 right-1 flex size-6 items-center justify-center rounded-control text-ink-sub opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-hover hover:text-ink data-[state=open]:opacity-100",
        focusRing,
        className,
      )}
    >
      <Ellipsis aria-hidden="true" className="size-4" strokeWidth={2} />
    </button>
  );
});
