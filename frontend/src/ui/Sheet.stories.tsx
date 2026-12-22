import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./Button";
import { Sheet } from "./Sheet";

const meta: Meta<typeof Sheet> = { title: "ui/Sheet", component: Sheet };
export default meta;

function Demo() {
  const [open, setOpen] = useState(true);
  return (
    <div className="p-6">
      <Button variant="secondary" onClick={() => setOpen(true)}>
        開く
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title="ワークスペースを閉じる">
        <p className="m-0">閉じても、タスクと会話の履歴は残ります。</p>
      </Sheet>
    </div>
  );
}

export const 開いた状態: StoryObj<typeof Sheet> = { render: () => <Demo /> };
