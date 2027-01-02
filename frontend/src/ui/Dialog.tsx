import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { cx } from "./cx";
import { IconButton } from "./IconButton";
import { isComposing } from "./keys";
import { useRestoreFocus } from "./useRestoreFocus";

type Props = {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
} & (
  | {
      blocking?: undefined;
      open: boolean;
      onOpenChange: (open: boolean) => void;
      // 長い文を扱うときに幅を広げる
      wide?: boolean;
      // 大きさを中身によらず一定にする。余白とスクロールは中身が持つ
      large?: boolean;
      // 見出しと「閉じる」を出さず、画面の上寄りに置く(検索)。題は読み上げにだけ出し、余白は中身が持つ。
      // 日本語の変換中の Esc では閉じない
      palette?: boolean;
      // 閉じたあとのフォーカス。preventDefault したら、開く前の場所へ戻さない
      onCloseAutoFocus?: (event: Event) => void;
    }
  | {
      // 答えるまで閉じられない形。描いている間は開いていて、置き場所が描くのをやめると消える。
      // 「閉じる」を出さず、Esc と外側のクリックで閉じず、ほかのダイアログや通知より手前に alertdialog として出し、
      // Tab は押せるボタンの間だけを回す。
      // holdFocus の間は、開いてもフォーカスを移さない(変換中の欄に残す)。
      // onPointerDown は、枠の中のどこかを押したら呼ぶ
      blocking: { holdFocus: boolean; onPointerDown?: () => void };
      open?: undefined;
      onOpenChange?: undefined;
      wide?: undefined;
      large?: undefined;
      palette?: undefined;
      onCloseAutoFocus?: undefined;
    }
);

// 見出しと閉じる / 中身 / 右寄せの操作
export function Dialog(props: Props) {
  const { open, onOpenChange, title, children, footer, wide = false, large = false, blocking, palette = false } = props;
  const holdFocus = blocking?.holdFocus ?? false;
  const restoreFocus = useRestoreFocus({ blocking: blocking !== undefined, holdFocus });
  const bodyId = useId();
  const content = useRef<HTMLDivElement>(null);

  // フォーカスを残す理由が無くなったら、枠へ移す。開いた時には何もしない
  // (ここで移すと、戻り先を覚える onOpenAutoFocus が呼ばれなくなる)
  const held = useRef(false);
  useLayoutEffect(() => {
    if (!holdFocus && held.current && !content.current?.contains(document.activeElement)) content.current?.focus();
    held.current = holdFocus;
  }, [holdFocus]);

  // 押せなくしたボタンからはフォーカスが外れるので、枠へ戻す
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (blocking && focused?.matches(":disabled") && content.current?.contains(focused)) content.current.focus();
  });

  return (
    <RadixDialog.Root open={blocking ? true : open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        {/* 幕を押しても開いたままのことがあるので、フォーカスを外さない(外れると、Tab が外へ出る) */}
        <RadixDialog.Overlay
          onMouseDown={preventDefault}
          className={cx("fixed inset-0 bg-scrim", blocking ? "z-70" : "z-40")}
        />
        <RadixDialog.Content
          ref={content}
          aria-describedby={blocking ? bodyId : undefined}
          {...(blocking && {
            role: "alertdialog",
            "data-blocking-dialog": "",
            onEscapeKeyDown: preventDefault,
            onPointerDownOutside: preventDefault,
            onKeyDownCapture: cycleButtons,
            onPointerDownCapture: blocking.onPointerDown,
          })}
          {...restoreFocus}
          onCloseAutoFocus={(e) => {
            props.onCloseAutoFocus?.(e);
            if (!e.defaultPrevented) restoreFocus.onCloseAutoFocus(e);
          }}
          {...(palette && {
            "aria-describedby": undefined,
            onEscapeKeyDown: (e: globalThis.KeyboardEvent) => {
              if (isComposing(e)) e.preventDefault();
            },
          })}
          tabIndex={-1}
          className={cx(
            palette ? "top-[12vh]" : "top-1/2 -translate-y-1/2",
            "fixed left-1/2 flex w-[calc(100%-2rem)] -translate-x-1/2 flex-col rounded-card border border-line bg-surface text-ui text-ink shadow-overlay outline-none",
            // large の上にはほかのダイアログが重なるので、その幕(z-40)が後から出て手前に来る高さに置く
            blocking ? "z-70" : large ? "z-40" : "z-50",
            large
              ? "h-[min(680px,85vh)] max-w-4xl"
              : cx(palette ? "max-h-[70vh]" : "max-h-[85vh]", wide ? "max-w-3xl" : "max-w-lg"),
          )}
        >
          {palette ? (
            <>
              <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
              {children}
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 border-b border-line px-3.5 py-3">
                <RadixDialog.Title className="m-0 flex-1 text-ui font-semibold">{title}</RadixDialog.Title>
                {!blocking && (
                  <RadixDialog.Close asChild>
                    <IconButton
                      label="閉じる"
                      icon={<X aria-hidden="true" className="size-3.5" strokeWidth={2} />}
                      // macOS の WebKit は押してもフォーカスを当てない。閉じる前の確かめから戻れるように当てておく
                      onClick={(e) => e.currentTarget.focus()}
                    />
                  </RadixDialog.Close>
                )}
              </div>
              <div id={bodyId} className={large ? "flex min-h-0 flex-1" : "flex-1 overflow-y-auto px-3.5 py-3"}>
                {children}
              </div>
            </>
          )}
          {footer && <div className="flex justify-end gap-2 border-t border-line px-3.5 py-2.5">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

const preventDefault = (e: { preventDefault: () => void }) => e.preventDefault();

// Tab と Shift+Tab で、押せるボタンの間を回す。macOS の WebKit は、設定によって Tab でボタンに移らないので自分で移す
function cycleButtons(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || isComposing(e.nativeEvent)) return;
  e.preventDefault();
  // Radix の回し方(端で折り返す)を重ねない
  e.stopPropagation();
  // 押しっぱなしでは移さない(ボタンの間を行き来して、どれを選んでいるか分からなくなる)
  if (e.repeat) return;
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  // 枠からは、Tab なら最初、Shift+Tab なら最後へ
  const next =
    at === -1 && e.shiftKey ? buttons.length - 1 : (at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
  (buttons[next] ?? e.currentTarget).focus();
}
