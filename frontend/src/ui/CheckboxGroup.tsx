import { useId } from "react";

export type CheckboxOption = { value: string; label: string; description?: string; disabled?: boolean };

type Props = {
  // 何を選ぶかの名前(group の名前)
  label: string;
  options: CheckboxOption[];
  // 選んでいる value。並びは options の順にそろえて返す
  value: string[];
  onValueChange: (value: string[]) => void;
  disabled?: boolean;
};

// 縦に並べた複数選択。RadioGroup と同じ並びで、いくつでも選べる
export function CheckboxGroup({ label, options, value, onValueChange, disabled }: Props) {
  const id = useId();
  const labelId = `${id}-label`;
  const toggle = (target: string, checked: boolean) => {
    onValueChange(options.map((o) => o.value).filter((v) => (v === target ? checked : value.includes(v))));
  };
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs font-medium text-ink">
        {label}
      </span>
      <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1.5">
        {options.map((option, i) => {
          const itemId = `${id}-${i}`;
          const descriptionId = `${itemId}-description`;
          return (
            <div key={option.value} className="grid grid-cols-[auto_1fr] items-center gap-x-2">
              <input
                type="checkbox"
                id={itemId}
                checked={value.includes(option.value)}
                onChange={(e) => toggle(option.value, e.target.checked)}
                disabled={disabled || option.disabled}
                aria-describedby={option.description ? descriptionId : undefined}
                className="peer size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
              />
              <label
                htmlFor={itemId}
                className="min-w-0 cursor-pointer text-ui break-all text-ink peer-disabled:cursor-not-allowed peer-disabled:text-ink-sub"
              >
                {option.label}
              </label>
              {option.description && (
                <span id={descriptionId} className="col-start-2 text-xs break-all text-ink-sub">
                  {option.description}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
