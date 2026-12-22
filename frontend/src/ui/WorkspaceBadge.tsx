import { cx } from "./cx";

// Tailwind は動的なクラス名を拾えないので、6 色を完全な名前で並べる
const colors = ["bg-ws-0", "bg-ws-1", "bg-ws-2", "bg-ws-3", "bg-ws-4", "bg-ws-5"];

// ワークスペースの頭文字の角丸四角。名前は隣に置く側が出すので、読み上げない
export function WorkspaceBadge({ name, colorIndex }: { name: string; colorIndex: number }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "flex size-[22px] shrink-0 items-center justify-center rounded-md text-xs font-bold text-on-accent shadow-[inset_0_1px_0] shadow-on-accent/25",
        colors[colorIndex % colors.length],
      )}
    >
      {[...name][0]?.toUpperCase()}
    </span>
  );
}
