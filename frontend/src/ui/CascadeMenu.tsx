import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect } from "react";
import { cx } from "./cx";
import { noDrag } from "./drag";
import { notifyLayerOpened } from "./layers";
import { CountOpen } from "./Popover";

type Props = {
  // ref と属性を受け取れる 1 つの要素(button か、forwardRef の部品)。メニューの名前にもなる
  trigger: ReactElement;
  // 省くと、開閉を自分で持つ
  defaultOpen?: boolean;
  children: ReactNode;
};

const panel =
  "z-50 flex max-h-[70vh] max-w-[min(360px,100vw-16px)] min-w-[150px] flex-col overflow-y-auto rounded-card border border-edge bg-surface-3 p-1.5 text-ui text-ink shadow-overlay outline-none motion-safe:animate-pop";

// 答えるまで閉じられないダイアログが手前に出たときは、閉じない(Popover と同じ)
const keepUnderBlocking = (e: { target: EventTarget | null; preventDefault: () => void }) => {
  if (e.target instanceof Element && e.target.closest("[data-blocking-dialog]")) e.preventDefault();
};

// 項目から横へ次の一覧が開くメニュー。↑↓ で移り、→ か Enter で次の一覧、← で前の一覧、Esc で全部閉じる
export function CascadeMenu({ trigger, defaultOpen, children }: Props) {
  return (
    // 後ろの画面を押せなくしない(Popover と同じ)
    <RadixMenu.Root modal={false} defaultOpen={defaultOpen}>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          onFocusOutside={keepUnderBlocking}
          style={noDrag}
          className={panel}
        >
          <CountOpen />
          <NotifyOpened />
          {children}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

// Radix がメニューへフォーカスを移すのは中身の effect のあとなので、次のタスクで知らせる
function NotifyOpened() {
  useEffect(() => {
    const timer = setTimeout(notifyLayerOpened);
    return () => clearTimeout(timer);
  }, []);
  return null;
}

type RowProps = {
  icon?: ReactNode;
  current?: boolean;
  disabled?: boolean;
  // 名前の下に小さく出す補足
  note?: string;
  children: ReactNode;
};

const row = (current: boolean) =>
  cx(
    "flex min-h-8 w-full shrink-0 cursor-default items-center gap-2 rounded-control px-2 py-1 outline-none select-none data-[disabled]:text-ink-sub",
    // 明るい地の上では副文字の比が 4.5:1 を割るので、行の中の副文字を文字の色まで上げる
    "data-[highlighted]:bg-hover data-[highlighted]:[--color-ink-sub:var(--color-ink)] data-[state=open]:bg-hover",
    current && "bg-selected font-medium [--color-ink-sub:var(--color-ink)]",
  );

function Label({ icon, current = false, note, children }: RowProps) {
  return (
    <>
      <Check aria-hidden="true" className={cx("size-3.5 shrink-0", !current && "invisible")} strokeWidth={2} />
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="wrap-anywhere">{children}</span>
        {note && <span className="text-2xs text-ink-sub">{note}</span>}
      </span>
    </>
  );
}

// 選ぶと、メニューを全部閉じる項目
export function CascadeItem({ onSelect, ...rest }: RowProps & { onSelect: () => void }) {
  const { current = false, disabled } = rest;
  return (
    <RadixMenu.Item
      disabled={disabled}
      aria-current={current ? "true" : undefined}
      onSelect={onSelect}
      className={row(current)}
    >
      <Label {...rest} />
    </RadixMenu.Item>
  );
}

// 横に次の一覧を開く項目。右に場所が無ければ左に開く。items は開いているあいだだけ描く
export function CascadeSub({ items, ...rest }: RowProps & { items: ReactNode }) {
  const { current = false, disabled } = rest;
  return (
    <RadixMenu.Sub>
      <RadixMenu.SubTrigger disabled={disabled} aria-current={current ? "true" : undefined} className={row(current)}>
        <Label {...rest} />
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
      </RadixMenu.SubTrigger>
      <RadixMenu.Portal>
        <RadixMenu.SubContent
          sideOffset={6}
          alignOffset={-6}
          collisionPadding={8}
          onFocusOutside={keepUnderBlocking}
          style={noDrag}
          className={panel}
        >
          {items}
        </RadixMenu.SubContent>
      </RadixMenu.Portal>
    </RadixMenu.Sub>
  );
}
