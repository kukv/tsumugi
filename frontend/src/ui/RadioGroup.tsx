import * as RadixRadioGroup from "@radix-ui/react-radio-group";
import { useId } from "react";

export type RadioOption = { value: string; label: string };

type Props = {
  // 何を選ぶかの名前(radiogroup の名前)
  label: string;
  options: RadioOption[];
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
};

// 縦に並べた単一選択。↑ ↓ で選択が移る
export function RadioGroup({ label, options, value, onValueChange, disabled }: Props) {
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs font-medium text-ink">
        {label}
      </span>
      <RadixRadioGroup.Root
        aria-labelledby={labelId}
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        className="flex flex-col gap-1.5"
      >
        {options.map((option, i) => {
          const itemId = `${id}-${i}`;
          return (
            <div key={option.value} className="flex items-center gap-2">
              <RadixRadioGroup.Item
                id={itemId}
                value={option.value}
                className="peer inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-ink-sub bg-surface-2 data-[state=checked]:border-accent disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <RadixRadioGroup.Indicator className="size-2 rounded-full bg-accent" />
              </RadixRadioGroup.Item>
              <label
                htmlFor={itemId}
                className="min-w-0 cursor-pointer break-all text-ui text-ink peer-disabled:cursor-not-allowed peer-disabled:text-ink-sub"
              >
                {option.label}
              </label>
            </div>
          );
        })}
      </RadixRadioGroup.Root>
    </div>
  );
}
