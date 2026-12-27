import { forwardRef, type TextareaHTMLAttributes, useId } from "react";
import { cx } from "./cx";
import { fieldClass, FieldFrame } from "./field";

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: string;
  error?: string;
  hint?: string;
};

// 複数行の入力欄。高さは className か rows で決める
export const TextArea = forwardRef<HTMLTextAreaElement, Props>(function TextArea(
  { label, error, hint, className, id, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const noteId = `${inputId}-note`;
  const note = error ?? hint;
  return (
    <FieldFrame label={label} htmlFor={inputId} noteId={noteId} error={error} hint={hint}>
      <textarea
        {...rest}
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? noteId : undefined}
        className={cx(fieldClass(!!error), "resize-none px-2.5 py-2 leading-relaxed", className)}
      />
    </FieldFrame>
  );
});
