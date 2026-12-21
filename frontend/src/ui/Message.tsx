import type { ReactNode } from "react";
import { cx } from "./cx";

// 送り手ごとの色(頭文字の地と名前の字)。あなたは主の色
const tones = {
  user: { badge: "bg-accent", name: "text-accent" },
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
  children: ReactNode;
};

// 会話の 1 通。横に頭文字、上に名前と時刻、下に吹き出し。読み上げの名前は「送り手」か「送り手 → 宛先」
export function Message({ author, to, initial, tone, side, time, children }: Props) {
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
        <div className="rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
          {children}
        </div>
      </div>
    </article>
  );
}
