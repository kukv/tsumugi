import { Ellipsis } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import { cx } from "../../ui/cx";

// 一覧の行。手元のタスクと相手のタスクで使う

// 字下げ。1 = タスク(グループが無いとき)、2 = グループの中のタスク、3 = その下。1 段 16px
export type Depth = 0 | 1 | 2 | 3;
const indents = ["pl-2", "pl-9", "pl-[52px]", "pl-[68px]"];

export const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink focus-visible:ring-inset";

export function Row({
  glyph,
  label,
  labelTitle,
  sub,
  subTitle,
  tooltip,
  note,
  selected,
  depth = 0,
  minor = false,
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
  // label の右に薄く添える名前(相手のタスクの、ワークスペースの名前)
  sub?: string;
  subTitle?: string;
  tooltip?: string;
  note: ReactNode;
  selected: boolean;
  depth?: Depth;
  // タスクの下のリードとエージェント。一回り小さく、薄くする
  minor?: boolean;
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
          indents[depth],
          minor && "text-xs",
          // 選んだ行と触れている行の明るい地では、副文字の比が 4.5:1 を割るか余裕が無いので、文字の色まで上げる
          selected
            ? "bg-selected font-medium [--color-ink-sub:var(--color-ink)]"
            : cx(
                minor ? "text-ink-sub group-hover:text-ink" : "text-ink",
                "group-hover:bg-hover group-hover:[--color-ink-sub:var(--color-ink)]",
              ),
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
            <span title={subTitle} className="max-w-16 shrink-0 truncate text-2xs text-ink-sub">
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
