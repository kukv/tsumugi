import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./cx";

// 送り手ごとの色(頭文字の地と名前の字)。あなたは色を付けない
const tones = {
  user: { badge: "bg-ink-sub", name: "text-ink-sub" },
  lead: { badge: "bg-lead", name: "text-lead" },
  agent: { badge: "bg-agent", name: "text-agent" },
} as const;

type Props = {
  // 送り手の名前
  author: string;
  // 宛先の名前。渡すと「送り手 → 宛先」と出す
  to?: string;
  // 丸い頭文字に出す 1 文字。左の発言にだけ出す
  initial: string;
  // 送り手の種類。色を決める
  tone: keyof typeof tones;
  // 置く側。会話の持ち主へ送った側の発言は右に寄せ、地を少し明るくする
  side: "left" | "right";
  time: string;
  // 送り手の名前の下に出す行。本文とは分け、長ければ切る
  note?: string | undefined;
  // 送れなかった理由。渡すと吹き出しを危険の色で縁取り、下に「送れませんでした: 理由」を出す
  failure?: string;
  // 吹き出しの左に置く操作。発言に触れるか、操作にフォーカスを置くと見える
  action?: ReactNode;
  children: ReactNode;
};

// 会話の 1 通。左の発言は横に頭文字、上に名前と時刻、下に吹き出し。読み上げの名前は「送り手」か「送り手 → 宛先」
export function Message({ author, to, initial, tone, side, time, note, failure, action, children }: Props) {
  const right = side === "right";
  const name = to ? `${author} → ${to}` : author;
  const bubble = (
    <div
      className={cx(
        "max-w-full min-w-0 rounded-[16px] px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap",
        right ? "rounded-tr-[5px] bg-bubble" : "rounded-tl-[5px] bg-surface-2",
        failure && "ring-1 ring-danger/50",
      )}
    >
      {children}
    </div>
  );
  return (
    <article
      aria-label={name}
      data-side={side}
      className={cx("group flex items-start gap-3", right && "flex-row-reverse")}
    >
      {!right && (
        <span
          aria-hidden="true"
          className={cx(
            "mt-0.5 flex size-[26px] shrink-0 items-center justify-center rounded-full text-xs font-bold text-ground",
            tones[tone].badge,
          )}
        >
          {initial}
        </span>
      )}
      <div className={cx("flex min-w-0 flex-col gap-1", right ? "max-w-[78%] items-end" : "flex-1 items-start")}>
        <div className="flex items-baseline gap-2 text-xs">
          <span className={cx("font-semibold", tones[tone].name)}>{author}</span>
          {to && <span className="text-ink-sub">→ {to}</span>}
          <span className="text-2xs text-idle">{time}</span>
        </div>
        {note && (
          <span title={note} className="max-w-full truncate text-2xs text-ink-sub">
            {note}
          </span>
        )}
        {action ? (
          <div className="flex max-w-full items-center gap-1.5">
            <div className="shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">{action}</div>
            {bubble}
          </div>
        ) : (
          bubble
        )}
        {failure && (
          <p className="m-0 flex items-start gap-1.5 text-xs text-danger">
            <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" strokeWidth={1.8} />
            <span className="break-words">送信できませんでした: {failure}</span>
          </p>
        )}
      </div>
    </article>
  );
}
