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
  // 注意を引く文にする(返事待ちなど)
  noteTone?: "sub" | "waiting";
  selected?: boolean;
  // 見出しの行(ワークスペース)
  heading?: boolean;
  // 行の右端に重ねる操作(IconButton の sm を 1 つ)。行のボタンの中には入れない(ボタンの入れ子は不正)。
  // 行にマウスを乗せたときと、行か操作にフォーカスがあるときだけ見せる
  action?: ReactNode;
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
  noteTone = "sub",
  selected = false,
  heading = false,
  action,
  onClick,
}: Props) {
  const hasAction = Boolean(action);
  const row = (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      aria-current={selected ? "true" : undefined}
      className={cx(
        indents[Math.min(depth, indents.length - 1)],
        "flex h-[34px] w-full items-center gap-2 rounded-control text-left text-ui hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
        // 操作の幅(26px と右の 4px)を見えない間も空けておき、出たり消えたりで名前がずれず、長い名前が操作の下に潜らないようにする
        hasAction ? "pr-9" : "pr-2",
        // 操作にマウスを移しても、行の色を残す
        hasAction && !selected && "group-hover:bg-ink/5",
        selected && "bg-selected hover:bg-selected",
        heading ? "font-medium text-ink-sub" : "text-ink",
      )}
    >
      <span aria-hidden="true" className="w-3 shrink-0 text-2xs text-idle">
        {expanded === undefined ? "" : expanded ? "▼" : "▶"}
      </span>
      {marker}
      <span className="min-w-0 truncate">{label}</span>
      {/* 読み上げの名前が「名前 文言」になるよう間を空ける(flex なので見た目は変わらない) */}
      {note && " "}
      {note && (
        <span className={cx("ml-auto shrink-0 text-2xs", noteTone === "waiting" ? "text-waiting" : "text-ink-sub")}>
          {note}
        </span>
      )}
    </button>
  );
  if (!hasAction) return row;
  return (
    <div className="group relative">
      {row}
      {/* hidden にしない(Tab で届くように)。34px の行の中で 26px の操作を上下の真ん中に置く */}
      <div className="absolute top-1 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        {action}
      </div>
    </div>
  );
}
