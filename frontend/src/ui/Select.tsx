import { useId } from "react";
import { cx } from "./cx";
import { fieldClass, FieldFrame } from "./field";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
};

// 標準の select に、欄の見た目を付ける
export function Select({ label, value, onChange, options, disabled }: Props) {
  const id = useId();
  return (
    <FieldFrame label={label} htmlFor={id} noteId={`${id}-note`}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={cx(fieldClass(false), "h-8 px-2")}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}
