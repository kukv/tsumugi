import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";

export function DiscardDialog({ onCancel, onDiscard }: { onCancel: () => void; onDiscard: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title="変更を破棄"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            キャンセル
          </Button>
          <Button variant="danger" onClick={onDiscard}>
            破棄
          </Button>
        </>
      }
    >
      <p className="m-0">保存していない変更を破棄しますか?</p>
    </Dialog>
  );
}
