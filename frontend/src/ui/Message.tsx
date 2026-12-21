import type { ReactNode } from "react";
import { cx } from "./cx";

type Props = {
  author: string;
  // 頭文字の四角に出す 1 文字
  initial: string;
  // あなたは主の色、相手は相手の色
  tone: "user" | "agent";
  time: string;
  children: ReactNode;
};

// 会話の 1 通。横に頭文字、上に名前と時刻、下に吹き出し。あなたの発言は右に寄せ、左右を反転する
export function Message({ author, initial, tone, time, children }: Props) {
  const user = tone === "user";
  return (
    <div className={cx("flex items-start gap-3", user && "flex-row-reverse")}>
      <span
        aria-hidden="true"
        className={cx(
          "flex size-8 shrink-0 items-center justify-center rounded-card text-ui font-bold text-on-accent",
          user ? "bg-accent" : "bg-agent",
        )}
      >
        {initial}
      </span>
      <div className={cx("flex max-w-[620px] min-w-0 flex-col gap-1", user && "items-end")}>
        <div className={cx("flex items-baseline gap-2 text-xs", user && "flex-row-reverse")}>
          <span className={cx("text-ui font-bold", user ? "text-accent" : "text-agent")}>{author}</span>
          <span className="text-idle">{time}</span>
        </div>
        <div className="rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
          {children}
        </div>
      </div>
    </div>
  );
}
