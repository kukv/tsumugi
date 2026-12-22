import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { IconButton } from "./IconButton";

export type RemovableItem = {
  value: string;
  label: string;
  // label の代わりに見せるもの。名前(読み上げ、外すボタン)は label のまま
  content?: ReactNode;
  // 項目の下に開く欄(その項目だけの入力など)
  detail?: ReactNode;
};

type Props = {
  // 一覧の名前(list の名前)。読み上げだけに使う
  label: string;
  items: RemovableItem[];
  onRemove: (value: string) => void;
  disabled?: boolean;
};

// 項目ごとに地を敷いた縦の一覧。項目ごとに右端に「<名前> を外す」ボタン、下に detail を置く。
// 外したら次の項目(無ければ前の項目)の外すボタンへフォーカスを移す。最後の 1 つを外したときの行き先は置く側が決める
export function RemovableList({ label, items, onRemove, disabled }: Props) {
  const id = useId();
  const labelId = `${id}-label`;
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // 外した項目と、外した後にフォーカスを移す項目。外した結果が描かれてから移す。
  // 置く側が外さなかった(項目が残っている)ときは移さずに捨て、後の描き直しでフォーカスを奪わない
  const pending = useRef<{ removed: string; next: string | undefined } | null>(null);
  useEffect(() => {
    if (pending.current === null) return;
    const { removed, next } = pending.current;
    pending.current = null;
    if (next !== undefined && !items.some((item) => item.value === removed)) buttons.current.get(next)?.focus();
  });
  const remove = (i: number) => {
    pending.current = { removed: items[i].value, next: (items[i + 1] ?? items[i - 1])?.value };
    onRemove(items[i].value);
  };
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="sr-only">
        {label}
      </span>
      {/* list-none にすると WebKit が list の役割を落とすので、role を書く */}
      <ul
        role="list"
        aria-labelledby={labelId}
        className="m-0 flex list-none flex-col gap-1.5 p-0"
      >
        {items.map((item, i) => {
          const nameId = `${id}-${i}`;
          return (
            <li key={item.value} className="rounded-control bg-surface-2">
              {/* detail の中の欄が項目ごとに同じ名前で並んでも、どの項目のものか分かるよう、項目の名前でまとめる */}
              <div role="group" aria-labelledby={nameId} className="flex flex-col gap-2 py-1 pr-1 pl-2.5">
                <div className="flex items-center gap-2">
                  <span id={nameId} className={item.content ? "sr-only" : "min-w-0 flex-1 break-all text-ui text-ink"}>
                    {item.label}
                  </span>
                  {item.content}
                  <IconButton
                    ref={(el) => {
                      if (el) buttons.current.set(item.value, el);
                      else buttons.current.delete(item.value);
                    }}
                    size="sm"
                    label={`${item.label} を外す`}
                    onClick={() => remove(i)}
                    disabled={disabled}
                    icon={<X aria-hidden="true" className="size-3.5" strokeWidth={2} />}
                  />
                </div>
                {item.detail && <div className="pr-1.5 pb-1.5">{item.detail}</div>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
