import * as RadixRadioGroup from "@radix-ui/react-radio-group";
import { useId } from "react";

// description は名前の下に小さく出す補足(読み上げでは説明として読む)
export type RadioOption = { value: string; label: string; description?: string };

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
          const descriptionId = `${itemId}-description`;
          return (
            // 補足を名前の下に置いても peer-disabled が効くよう、ボタン・名前・補足を兄弟のまま格子に並べる
            <div key={option.value} className="grid grid-cols-[auto_1fr] items-center gap-x-2">
              <RadixRadioGroup.Item
                id={itemId}
                value={option.value}
                aria-describedby={option.description ? descriptionId : undefined}
                className="peer inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-ink-sub bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-accent"
              >
                <RadixRadioGroup.Indicator className="size-2 rounded-full bg-accent" />
              </RadixRadioGroup.Item>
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
      </RadixRadioGroup.Root>
    </div>
  );
}
