import { forwardRef, type TextareaHTMLAttributes } from "react";
import { cx } from "./cx";

const sizes = {
  md: { copy: "after:max-h-[220px] after:px-2.5 after:py-1.5", field: "px-2.5 py-1.5" },
  lg: { copy: "after:max-h-[320px] after:px-2 after:py-1", field: "px-2 py-1" },
};

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className" | "rows" | "value"> & {
  value: string;
  // 伸びる上限と余白。md は 220px、lg は 320px まで
  size: keyof typeof sizes;
};

// 書いた分だけ上限まで伸びる入力欄。枠は置く側が付ける。
// 同じ文を見えない形で重ね、その高さに欄を合わせる。字の大きさと余白は欄と同じにする。末尾の空白は、最後の改行を 1 行と数えるため
export const GrowingTextArea = forwardRef<HTMLTextAreaElement, Props>(function GrowingTextArea(
  { value, size, ...rest },
  ref,
) {
  const { copy, field } = sizes[size];
  return (
    <div
      data-text={`${value} `}
      className={cx(
        "grid grid-cols-1 after:invisible after:overflow-hidden after:content-[attr(data-text)] after:[grid-area:1/1]",
        "after:text-sm after:leading-relaxed after:break-words after:whitespace-pre-wrap",
        copy,
      )}
    >
      <textarea
        {...rest}
        ref={ref}
        rows={1}
        value={value}
        className={cx(
          "min-w-0 resize-none bg-transparent text-sm leading-relaxed text-ink outline-none [grid-area:1/1] placeholder:text-ink-sub",
          field,
        )}
      />
    </div>
  );
});
