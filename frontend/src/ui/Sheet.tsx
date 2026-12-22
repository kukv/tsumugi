import * as RadixDialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { useRestoreFocus } from "./useRestoreFocus";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
};

// 窓の上端から下りてくるシート(幅 700px、上の角は丸めない)
export function Sheet({ open, onOpenChange, title, children }: Props) {
  const restoreFocus = useRestoreFocus();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-scrim" />
        <RadixDialog.Content
          aria-describedby={undefined}
          {...restoreFocus}
          tabIndex={-1}
          className="fixed top-0 left-1/2 z-50 flex max-h-[85vh] w-[min(700px,100%)] -translate-x-1/2 flex-col rounded-b-pane border border-t-0 border-line bg-surface-3 text-ui text-ink shadow-overlay outline-none"
        >
          <RadixDialog.Title className="m-0 px-4 pt-3.5 text-base font-semibold">{title}</RadixDialog.Title>
          <div className="flex-1 overflow-y-auto px-4 pt-2 pb-4">{children}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
