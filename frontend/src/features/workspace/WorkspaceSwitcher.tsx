import { useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";
import { orderWorkspaces, workspaceWaiting } from "./workspaceOrder";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: WorkspaceView[];
  // 最近開いた順のワークスペース名
  recent: string[];
  onPick: (name: string) => void;
  onNewWorkspace: () => void;
  onCloseWorkspace: (name: string) => void;
};

// ワークスペースの切り替えの一覧(⌘O)。名前で絞り込み、行を押して選ぶ。アイコンに載り切らない分もここから選べる。
// 押したら一覧を閉じる(ダイアログを重ねない)
export function WorkspaceSwitcher({ open, onOpenChange, onNewWorkspace, ...rest }: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="ワークスペースを切り替える"
      footer={
        <Button
          variant="secondary"
          onClick={() => {
            onNewWorkspace();
            onOpenChange(false);
          }}
        >
          ＋ 新しいワークスペース
        </Button>
      }
    >
      {/* 開いている間だけ mount するので、絞り込みの文字は開き直すと空に戻る */}
      <SwitcherBody onOpenChange={onOpenChange} {...rest} />
    </Dialog>
  );
}

function SwitcherBody({
  onOpenChange,
  workspaces,
  recent,
  onPick,
  onCloseWorkspace,
}: Pick<Props, "onOpenChange" | "workspaces" | "recent" | "onPick" | "onCloseWorkspace">) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const rows = orderWorkspaces(workspaces, recent).filter((w) => w.name.toLowerCase().includes(needle));

  return (
    <div className="flex flex-col gap-3">
        <TextField label="絞り込む" value={query} onChange={(e) => setQuery(e.target.value)} />
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {rows.map((w) => {
            const waiting = workspaceWaiting(w);
            return (
              <li key={w.name} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onPick(w.name);
                    onOpenChange(false);
                  }}
                  className="flex h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-2 text-left text-ui text-ink hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                >
                  <span className="min-w-0 truncate">{w.name}</span>
                  {" "}
                  <span className="ml-auto shrink-0 text-2xs text-ink-sub">タスク {w.tasks.length}</span>
                  {waiting > 0 && (
                    <>
                      {" "}
                      <span className="shrink-0 text-2xs text-waiting">返事待ち {waiting}</span>
                    </>
                  )}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${w.name} を閉じる`}
                  onClick={() => {
                    onCloseWorkspace(w.name);
                    onOpenChange(false);
                  }}
                >
                  閉じる…
                </Button>
              </li>
            );
          })}
        </ul>
    </div>
  );
}
