import { useEffect, useRef } from "react";
import type { CommandView } from "../../api/client";
import { cx } from "../../ui/cx";
import { firstLine } from "./slashCommands";

type Props = {
  id: string;
  commands: CommandView[];
  // 選択中の位置
  selected: number;
  onPick: (command: CommandView) => void;
};

// 行の id。入力欄の aria-activedescendant に使う
export function suggestionId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

// コマンドの候補の一覧。入力欄の上に重ねる。フォーカスは欄に残し、選択は欄のキーで動かす
export function SlashSuggestions({ id, commands, selected, onPick }: Props) {
  const listRef = useRef<HTMLUListElement>(null);

  // 選択中の行が見えるところまでスクロールする
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[selected] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [selected]);

  return (
    <ul
      ref={listRef}
      id={id}
      role="listbox"
      aria-label="コマンドの候補"
      className="absolute inset-x-0 bottom-full m-0 mb-2 max-h-64 list-none overflow-y-auto rounded-card border border-edge bg-surface-3 p-1 shadow-overlay motion-safe:animate-pop"
    >
      {commands.map((command, i) => {
        const active = i === selected;
        const rowId = suggestionId(id, i);
        return (
          <li
            // 出どころの違う同じ名前が並ぶことがあるので、位置も含める
            key={`${i}-${command.name}`}
            id={rowId}
            role="option"
            aria-selected={active}
            aria-labelledby={`${rowId}-name`}
            aria-describedby={`${rowId}-description`}
            // 押してもフォーカスを欄から外さない
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(command)}
            className={cx(
              "group flex cursor-default items-baseline gap-2 rounded-control px-2.5 py-1.5 text-ui",
              active ? "bg-selected" : "hover:bg-hover",
            )}
          >
            <span id={`${rowId}-name`} className="shrink-0 text-ink">
              /{command.name}
            </span>
            {/* surface-3 に重ねた行の上では ink-sub が 4.5:1 を割るので、選んでいる行と触れている行は ink にする */}
            <span
              id={`${rowId}-description`}
              className={cx("flex min-w-0 gap-2", active ? "text-ink" : "text-ink-sub group-hover:text-ink")}
            >
              {command.argumentHint !== "" && <span className="shrink-0">{command.argumentHint}</span>}
              <span className="min-w-0 truncate">{firstLine(command.description)}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
