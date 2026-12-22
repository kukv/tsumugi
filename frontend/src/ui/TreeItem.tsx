import type { ReactNode } from "react";
import { cx } from "./cx";

type Props = {
  // 字下げの段(0 から 2)
  depth: number;
  label: string;
  // 渡すと開閉の矢印を出し、aria-expanded を付ける
  expanded?: boolean;
  // 名前の前に置く印(状態の点など)
  marker?: ReactNode;
  // 右に添える短い文(状態の文言など)。読み上げの名前にも入る
  note?: string;
  // 見せずに読み上げの名前にだけ入れる文(名前と note の間に入る)
  srNote?: string;
  // 注意を引く文にする(返事待ちなど)
  noteTone?: "sub" | "waiting";
  selected?: boolean;
  // 選んだタスクの明るい塊の中の行。選んでいる行は、塊の地より強い色にする
  inBlock?: boolean;
  // 見出しの行(ワークスペース)
  heading?: boolean;
  onClick: () => void;
};

// 段ごとの字下げ(ワークスペース → タスク → エージェント)
const indents = ["pl-2", "pl-6", "pl-10"];

// ツリーの 1 行。押すと開閉するか、その行を選ぶ
export function TreeItem({
  depth,
  label,
  expanded,
  marker,
  note,
  srNote,
  noteTone = "sub",
  selected = false,
  inBlock = false,
  heading = false,
  onClick,
}: Props) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      aria-current={selected ? "true" : undefined}
      className={cx(
        indents[Math.min(depth, indents.length - 1)],
        "flex h-[34px] w-full items-center gap-2 rounded-control pr-2 text-left text-ui focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
        // 塊の中は、触れている行を選んでいる行(ink/5)より弱くする。ink/5 より濃くすると副文字が 4.5:1 を割る
        selected
          ? inBlock
            ? "bg-ink/5"
            : "bg-selected"
          : inBlock
            ? "hover:bg-ink/3"
            : "hover:bg-ink/5",
        heading ? "font-medium text-ink-sub" : "text-ink",
      )}
    >
      <span aria-hidden="true" className="w-3 shrink-0 text-2xs text-idle">
        {expanded === undefined ? "" : expanded ? "▼" : "▶"}
      </span>
      {marker}
      <span className="min-w-0 truncate">{label}</span>
      {/* 読み上げの名前が「名前 文言」になるよう間を空ける(flex なので見た目は変わらない) */}
      {srNote && " "}
      {srNote && <span className="sr-only">{srNote}</span>}
      {note && " "}
      {note && (
        <span className={cx("ml-auto shrink-0 text-2xs", noteTone === "waiting" ? "text-waiting" : "text-ink-sub")}>
          {note}
        </span>
      )}
    </button>
  );
}
