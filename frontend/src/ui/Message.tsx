import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./cx";

// 送り手ごとの色(頭文字の地と名前の字)。あなたは主の色
const tones = {
  user: { badge: "bg-accent", name: "text-accent-ink" },
  orchestrator: { badge: "bg-orchestrator", name: "text-orchestrator" },
  agent: { badge: "bg-agent", name: "text-agent" },
} as const;

type Props = {
  // 送り手の名前
  author: string;
  // 宛先の名前。渡すと「送り手 → 宛先」と出す
  to?: string;
  // 頭文字の四角に出す 1 文字
  initial: string;
  // 送り手の種類。色を決める
  tone: keyof typeof tones;
  // 置く側。会話の持ち主へ送った側の発言は右に寄せ、左右を反転する
  side: "left" | "right";
  time: string;
  // 送れなかった理由。渡すと吹き出しの縁を危険の色にし、下に「送れませんでした: 理由」を出す
  failure?: string;
  children: ReactNode;
};

// 会話の 1 通。横に頭文字、上に名前と時刻、下に吹き出し。読み上げの名前は「送り手」か「送り手 → 宛先」
export function Message({ author, to, initial, tone, side, time, failure, children }: Props) {
  const right = side === "right";
  const name = to ? `${author} → ${to}` : author;
  return (
    <article aria-label={name} data-side={side} className={cx("flex items-start gap-3", right && "flex-row-reverse")}>
      <span
        aria-hidden="true"
        className={cx(
          "flex size-8 shrink-0 items-center justify-center rounded-card text-ui font-bold text-on-accent",
          tones[tone].badge,
        )}
      >
        {initial}
      </span>
      <div className={cx("flex max-w-[620px] min-w-0 flex-col gap-1", right && "items-end")}>
        <div className={cx("flex items-baseline gap-2 text-xs", right && "flex-row-reverse")}>
          <span className="text-ui">
            <span className={cx("font-bold", tones[tone].name)}>{author}</span>
            {to && <span className="text-ink-sub"> → {to}</span>}
          </span>
          <span className="text-idle">{time}</span>
        </div>
        <div
          className={cx(
            "rounded-card border bg-surface-2 px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap",
            failure ? "border-danger/40" : "border-line",
          )}
        >
          {children}
        </div>
        {failure && (
          <p className="m-0 flex items-start gap-1.5 text-xs text-danger">
            <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" strokeWidth={1.8} />
            <span className="break-words">送れませんでした: {failure}</span>
          </p>
        )}
      </div>
    </article>
  );
}
