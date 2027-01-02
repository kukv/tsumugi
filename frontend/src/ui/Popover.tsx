import * as RadixPopover from "@radix-ui/react-popover";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { cx } from "./cx";
import { noDrag } from "./drag";
import { useRestoreFocus } from "./useRestoreFocus";

type Props = {
  label: string;
  // ref と属性を受け取れる 1 つの要素(button か、forwardRef の部品)
  trigger: ReactElement;
  // 省くと、開閉を自分で持つ
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "end";
  width: number;
  children: ReactNode;
};

const SelectContext = createContext<(onSelect: () => void) => void>(() => {
  throw new Error("PopoverItem は Popover の中で使う");
});

const CountContext = createContext<(delta: 1 | -1) => void>(() => {});

// 中の小窓が開くと 1、閉じると -1 を受け取る。小窓を開いているあいだショートカットを止める側が使う
export const PopoverCounter = CountContext.Provider;

// 開いているあいだだけ描く。開いたまま置き場所ごと消えたときも数え漏らさないよう、onOpenChange でなくここで数える
export function CountOpen() {
  const count = useContext(CountContext);
  useEffect(() => {
    count(1);
    return () => count(-1);
  }, [count]);
  return null;
}

// ボタンの下に出す小窓。外を押すか Esc で閉じる
export function Popover({ label, trigger, open, onOpenChange, align = "start", width, children }: Props) {
  const [ownOpen, setOwnOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 選んだ項目の動作。閉じてフォーカスを戻し終えるまで覚えておく
  const pending = useRef<(() => void) | null>(null);
  // 開いたときの置き先はダイアログと同じ(data-autofocus の欄か、小窓自体)。戻す先は trigger に決まっているので使わない
  const { onOpenAutoFocus } = useRestoreFocus();

  const change = (next: boolean, onSelect: (() => void) | null = null) => {
    pending.current = onSelect;
    setOwnOpen(next);
    onOpenChange?.(next);
  };

  // Radix は onCloseAutoFocus のあとで trigger へ戻すので、選んだときは自分で先に戻してから動作を呼ぶ。
  // 動作が開くダイアログは「今のフォーカス」を戻り先に覚え、動作が出す入力欄はフォーカスを持ち続けられる
  const onCloseAutoFocus = (event: Event) => {
    const onSelect = pending.current;
    if (!onSelect) return;
    pending.current = null;
    event.preventDefault();
    triggerRef.current?.focus();
    onSelect();
  };

  return (
    <RadixPopover.Root open={open ?? ownOpen} onOpenChange={(next) => change(next)}>
      <RadixPopover.Trigger asChild ref={triggerRef}>
        {trigger}
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          aria-label={label}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          // 答えるまで閉じられないダイアログが手前に出たときは、閉じない。ほかへ移ったときは今までどおり閉じる
          onFocusOutside={(e) => {
            if (e.target instanceof Element && e.target.closest("[data-blocking-dialog]")) e.preventDefault();
          }}
          style={{ ...noDrag, width }}
          className="z-50 flex max-h-[70vh] flex-col overflow-y-auto rounded-card border border-edge bg-surface-3 p-1.5 text-ui text-ink shadow-overlay outline-none motion-safe:animate-pop"
        >
          <CountOpen />
          <SelectContext.Provider value={(onSelect) => change(false, onSelect)}>{children}</SelectContext.Provider>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

type ItemProps = {
  // 小窓が閉じ、フォーカスが trigger に戻ったあとで 1 回だけ呼ぶ
  onSelect: () => void;
  icon?: LucideIcon;
  current?: boolean;
  // 切り替えの項目なら、今オンか。読み上げに aria-pressed で伝える(省くと切り替えでない)
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
};

export function PopoverItem({ onSelect, icon: Icon, current = false, pressed, disabled = false, children }: ItemProps) {
  const select = useContext(SelectContext);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={current ? "true" : undefined}
      aria-pressed={pressed}
      onClick={() => select(onSelect)}
      className={cx(
        "flex min-h-8 w-full shrink-0 items-center gap-2.5 rounded-control px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent-ink",
        // 明るい地の上では副文字の比が 4.5:1 を割るので、行の中の副文字を文字の色まで上げる
        current
          ? "bg-selected font-medium [--color-ink-sub:var(--color-ink)]"
          : disabled
            ? "text-ink-sub"
            : "hover:bg-hover hover:[--color-ink-sub:var(--color-ink)]",
      )}
    >
      {Icon && (
        <span aria-hidden="true" className="flex w-[22px] shrink-0 justify-center">
          <Icon className="size-4 text-ink-sub" strokeWidth={1.8} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

export function PopoverSeparator() {
  return <div className="m-1.5 h-px shrink-0 bg-line" />;
}

// 押しても小窓を閉じず、下に中の項目を開く項目
export function PopoverExpand({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-8 w-full shrink-0 items-center gap-2.5 rounded-control px-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent-ink"
      >
        <span aria-hidden="true" className="flex w-[22px] shrink-0 justify-center">
          <Icon className="size-4 text-ink-sub" strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronDown aria-hidden="true" className={cx("size-3.5 text-ink-sub", open && "rotate-180")} />
      </button>
      {open && <div className="flex flex-col pl-4">{children}</div>}
    </>
  );
}
