import { Circle, CircleMinus, LoaderCircle, type LucideIcon, Network, SquareTerminal } from "lucide-react";
import { cx } from "./cx";

// エージェントの状態(AgentView.status)の印。色だけでなく形でも分ける。文言は隣に置く側が出すので、印は読み上げない
const icons: Record<string, { icon: LucideIcon; className: string; strokeWidth: number }> = {
  starting: { icon: LoaderCircle, className: "text-working motion-safe:animate-spin", strokeWidth: 2.4 },
  working: { icon: LoaderCircle, className: "text-working motion-safe:animate-spin", strokeWidth: 2.4 },
  stopped: { icon: CircleMinus, className: "text-idle", strokeWidth: 2 },
  terminal: { icon: SquareTerminal, className: "text-ink-sub", strokeWidth: 2 },
};
// 待機中と、知らない値
const idle = { icon: Circle, className: "text-idle", strokeWidth: 2 };

export function StatusGlyph({ status }: { status: string }) {
  const { icon: Icon, className, strokeWidth } = icons[status] ?? idle;
  return (
    <span aria-hidden="true" data-status={status} className="flex size-4 shrink-0 items-center justify-center">
      {status === "waiting" ? (
        <span className="size-2 rounded-full bg-waiting ring-3 ring-waiting/25" />
      ) : (
        <Icon className={cx("size-[13px] shrink-0", className)} strokeWidth={strokeWidth} />
      )}
    </span>
  );
}

const orchestratorColors: Record<string, string> = {
  starting: "text-working",
  working: "text-working",
  waiting: "text-waiting",
};

// オーケストレーターのいるタスクの印。形で指揮だと分け、色は指揮の状態
export function OrchestratorGlyph({ status }: { status: string }) {
  return (
    <span aria-hidden="true" data-status={status} className="flex size-4 shrink-0 items-center justify-center">
      <Network className={cx("size-4", orchestratorColors[status] ?? "text-idle")} strokeWidth={2} />
    </span>
  );
}
