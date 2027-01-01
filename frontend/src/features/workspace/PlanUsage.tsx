import { useQuery } from "@tanstack/react-query";
import type { AI, PlanUsageView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { Meter } from "../../ui/Meter";

const refetchMs = 5 * 60_000;

const aiNames: Record<AI, string> = { claude: "Claude", openai: "OpenAI" };

// 今日なら「18:00」、ほかの日なら「12/29 09:00」にする
function when(at: string, now: Date): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

// サイドバーの下に出す、AI ごとのプランの使用率。取れていなければ何も描かない(通知も出さない)
export function PlanUsage() {
  const { api } = useApp();
  const { data, dataUpdatedAt, errorUpdatedAt } = useQuery({
    queryKey: queryKeys.planUsage,
    queryFn: () => api.planUsage(),
    refetchInterval: refetchMs,
    // 窓が隠れているあいだは止める
    refetchIntervalInBackground: false,
  });
  // 「今」は最後に問い合わせた時刻にする。取り直しのたびに描き直され、取り直せていない値の古さが分かる
  const now = new Date(Math.max(dataUpdatedAt, errorUpdatedAt));
  return data?.map((usage) => <AIUsage key={usage.ai} usage={usage} now={now} />);
}

function AIUsage({ usage, now }: { usage: PlanUsageView; now: Date }) {
  const name = aiNames[usage.ai];
  const stale = now.getTime() - new Date(usage.takenAt).getTime() > refetchMs;
  return (
    <div className="flex shrink-0 flex-col gap-0.5 px-4 pt-2 text-2xs text-ink-sub tabular-nums">
      <h2 className="m-0 text-2xs font-semibold">{name}</h2>
      <ul
        aria-label={`${name} のプランの使用率`}
        title={stale ? `${when(usage.takenAt, now)} に取得` : undefined}
        className="m-0 flex list-none flex-col gap-1.5 p-0"
      >
        {usage.windows.map((w, i) => (
          // 同じ名前の枠が並ぶことがあるので、順番で見分ける
          <li key={i}>
            <div className="flex items-center gap-2">
              <span className="min-w-4 shrink-0">{w.name}</span>
              {/* プランの枠には色を変える閾値が無い */}
              <Meter percent={w.percent} high={false} label={`${w.name} の使用率`} />
              <span className="w-8 shrink-0 text-right">{Math.round(w.percent)}%</span>
            </div>
            {w.resetsAt && <div className="text-right">{when(w.resetsAt, now)} リセット</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
