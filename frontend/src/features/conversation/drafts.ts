import { useSyncExternalStore } from "react";
import type { AttachmentView } from "../../api/client";

// 送る前の添付。コピーを置き終わるまで view は null。key は画面の中だけの ID
export type DraftFile = { key: string; name: string; view: AttachmentView | null };

const noFiles: DraftFile[] = [];

// 書きかけの文と添付をエージェントの ID ごとに持つ。Shell が PC ごとに 1 つ作って渡す。
// Shell の state にしないのは、1 文字打つたびに画面全体を描き直さないため。アプリを閉じると消える
export function createDrafts() {
  const texts = new Map<string, string>();
  const files = new Map<string, DraftFile[]>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const get = (agentId: string) => texts.get(agentId) ?? "";
  const set = (agentId: string, text: string) => {
    texts.set(agentId, text);
    emit();
  };
  const getFiles = (agentId: string) => files.get(agentId) ?? noFiles;
  const setFiles = (agentId: string, next: DraftFile[]) => {
    files.set(agentId, next);
    emit();
  };
  return {
    get,
    set,
    files: getFiles,
    addFiles: (agentId: string, added: DraftFile[]) => setFiles(agentId, [...getFiles(agentId), ...added]),
    // コピーを置き終えた添付に、その中身を入れる。もう外していたら false
    placeFile: (agentId: string, key: string, view: AttachmentView): boolean => {
      const list = getFiles(agentId);
      if (!list.some((f) => f.key === key)) return false;
      setFiles(
        agentId,
        list.map((f) => (f.key === key ? { ...f, view } : f)),
      );
      return true;
    },
    removeFile: (agentId: string, key: string) =>
      setFiles(
        agentId,
        getFiles(agentId).filter((f) => f.key !== key),
      ),
    // 送れた文と添付を消す。返事を待つあいだに書き足した文と、付け足した添付は残す
    clearSent: (agentId: string, text: string, sent: DraftFile[]) => {
      const keys = new Set(sent.map((f) => f.key));
      files.set(
        agentId,
        getFiles(agentId).filter((f) => !keys.has(f.key)),
      );
      if (get(agentId) === text) texts.set(agentId, "");
      emit();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;

// PC の ID ごとの書きかけ。エージェントの ID は PC をまたぐと重なりうる
export function createDraftsByMachine(): (machine: string) => Drafts {
  const all = new Map<string, Drafts>();
  return (machine) => {
    const drafts = all.get(machine) ?? createDrafts();
    all.set(machine, drafts);
    return drafts;
  };
}

export function useDraft(drafts: Drafts, agentId: string): string {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(agentId));
}

export function useDraftFiles(drafts: Drafts, agentId: string): DraftFile[] {
  return useSyncExternalStore(drafts.subscribe, () => drafts.files(agentId));
}
