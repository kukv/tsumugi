import { type ClipboardEvent, type DragEvent, useState } from "react";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { attach, discard, filesOf, pastesFiles } from "./attach";
import { type Drafts, useDraftFiles } from "./drafts";

// 書きかけの添付。選ぶ・貼り付ける・ドロップする・外す。onEdit は足すか外す前に呼ぶ
export function useAttachments(agentId: string, drafts: Drafts, onEdit: () => void) {
  const { api, online } = useApp();
  const files = useDraftFiles(drafts, agentId);
  // ファイルを入力欄の上に運んでいるか
  const [dragging, setDragging] = useState(false);

  const add = (added: File[]) => {
    if (added.length === 0) return;
    // 貼り付けとドロップはボタンと違って止められないので、ここで断る
    if (!online) {
      showNotice("接続が切れているため、添付できません");
      return;
    }
    onEdit();
    void attach(api, drafts, agentId, added, showNotice);
  };
  const addFrom = (data: DataTransfer) => {
    const { files: added, folders } = filesOf(data);
    if (folders) showNotice("フォルダは添付できません");
    add(added);
  };
  const remove = (key: string) => {
    onEdit();
    const view = files.find((f) => f.key === key)?.view;
    drafts.removeFile(agentId, key);
    if (view) discard(api, agentId, view.id);
  };

  return {
    files,
    add,
    remove,
    dragging,
    onPaste: (e: ClipboardEvent) => {
      if (!pastesFiles(e.clipboardData)) return;
      e.preventDefault();
      addFrom(e.clipboardData);
    },
    dropHandlers: {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      },
      onDragLeave: (e: DragEvent) => {
        // 中の要素へ移っただけのときは外さない
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: (e: DragEvent) => {
        setDragging(false);
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        addFrom(e.dataTransfer);
      },
    },
  };
}
