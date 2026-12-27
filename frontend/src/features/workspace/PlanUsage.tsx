import { useQuery } from "@tanstack/react-query";
import type { PlanUsageView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Meter } from "../../ui/Meter";

const refetchMs = 5 * 60_000;

// 今日なら「18:00」、ほかの日なら「12/29」にする
function when(at: string, now: Date): string {
  const d = new Date(at);
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

// サイドバーの下に出すプランの使用率(5 時間と週の枠)。取れていなければ何も描かない(通知も出さない)
export function PlanUsage() {
  const { api } = useApp();
  const { data, dataUpdatedAt, errorUpdatedAt } = useQuery({
    queryKey: ["plan-usage"],
    queryFn: () => api.planUsage(),
    refetchInterval: refetchMs,
    // 窓が隠れているあいだは止める
    refetchIntervalInBackground: false,
  });
  if (!data?.known) return null;
  const windows: [string, PlanUsageView["fiveHour"]][] = [
    ["5h", data.fiveHour],
    ["週", data.weekly],
  ];
  const known = windows.filter(([, w]) => w.known);
  if (known.length === 0) return null;
  // 「今」は最後に問い合わせた時刻にする。取り直しのたびに描き直され、取り直せていない値の古さが分かる
  const now = new Date(Math.max(dataUpdatedAt, errorUpdatedAt));
  const stale = now.getTime() - new Date(data.takenAt).getTime() > refetchMs;
  return (
    <ul
      aria-label="プランの使用率"
      title={stale ? `${when(data.takenAt, now)} に取得` : undefined}
      className="m-0 flex shrink-0 list-none flex-col gap-0.5 px-4 pt-2 text-2xs text-ink-sub tabular-nums"
    >
      {known.map(([label, w]) => (
        <li key={label} className="flex items-center gap-2">
          <span className="w-4 shrink-0">{label}</span>
          {/* プランの枠には色を変える閾値が無い */}
          <Meter percent={w.percent} high={false} label={`${label} の使用率`} />
          <span className="w-8 shrink-0 text-right">{Math.round(w.percent)}%</span>
          <span className="w-[84px] shrink-0 whitespace-nowrap">
            {w.resetsAt && `${when(w.resetsAt, now)} リセット`}
          </span>
        </li>
      ))}
    </ul>
  );
}
