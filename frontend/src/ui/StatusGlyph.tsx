import { Check, Circle, LoaderCircle } from "lucide-react";

function mark(status: string) {
  switch (status) {
    case "starting":
    case "working":
      return <LoaderCircle className="size-[15px] text-working motion-safe:animate-spin" strokeWidth={2.6} />;
    case "waiting":
      return <span className="size-2 rounded-full bg-waiting ring-3 ring-waiting/25" />;
    case "done":
      return (
        <span className="flex size-3.5 items-center justify-center rounded-full bg-done text-ground">
          <Check className="size-2.5" strokeWidth={4} />
        </span>
      );
    default:
      // 待機中と停止中(どちらも動きなし)と、知らない値
      return <Circle className="size-[13px] text-idle" strokeWidth={2} />;
  }
}

// エージェント(AgentView.status)とタスク(完了は done)の状態の印。色だけでなく形でも分ける。
// 文言は隣に置く側が出すので、印は読み上げない
export function StatusGlyph({ status }: { status: string }) {
  return (
    <span aria-hidden="true" data-status={status} className="flex size-4 shrink-0 items-center justify-center">
      {mark(status)}
    </span>
  );
}
