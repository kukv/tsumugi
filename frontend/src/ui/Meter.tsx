import { cx } from "./cx";

// 使用率の細い横棒。割合の文字は置く側が出す。high は色を変える閾値を超えたとき
export function Meter({ percent, high, label }: { percent: number; high: boolean; label: string }) {
  // 上限を超えた値(112% など)は満タンにする
  const filled = Math.min(100, Math.max(0, percent));
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={filled}
      // valuenow は範囲に収めるので、読み上げには実際の割合を渡す
      aria-valuetext={`${Math.round(percent)}%`}
      className="block h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-line"
    >
      <span
        className={cx("block h-full rounded-full", high ? "bg-waiting" : "bg-accent-ink")}
        style={{ width: `${filled}%` }}
      />
    </span>
  );
}
