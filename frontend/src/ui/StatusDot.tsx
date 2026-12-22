import { cx } from "./cx";

// エージェントの状態(AgentView.status)ごとの色。文言は隣に置く側が出すので、点は読み上げない
const colors: Record<string, string> = {
  starting: "bg-working",
  working: "bg-working",
  waiting: "bg-waiting",
};

export function StatusDot({ status, className }: { status: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-status={status}
      // 待機中・停止中・ターミナルで操作中と知らない値は弱い色
      className={cx("inline-block size-2 shrink-0 rounded-full", colors[status] ?? "bg-idle", className)}
    />
  );
}

// オーケストレーターの状態ごとの ◎ の色。点と同じく、文言は隣に置く側が出す
const ringColors: Record<string, string> = {
  starting: "text-working",
  working: "text-working",
  waiting: "text-waiting",
};

export function OrchestratorMark({ status }: { status: string }) {
  return (
    <span
      aria-hidden="true"
      data-status={status}
      className={cx("inline-block w-2 shrink-0 text-center text-2xs leading-none", ringColors[status] ?? "text-idle")}
    >
      ◎
    </span>
  );
}
