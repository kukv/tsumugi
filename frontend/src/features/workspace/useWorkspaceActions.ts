import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice, showNotice } from "../../app/notice";
import { queryKeys } from "../../app/queryKeys";
import { useRefreshTree } from "./useTree";

// メニューからすぐ行う操作。失敗は通知に出す
export function useWorkspaceActions() {
  const { api } = useApp();
  const refresh = useRefreshTree();
  const openPolicy = useMutation({
    mutationFn: (name: string) => api.openPolicy(name),
    onError: showErrorNotice,
  });
  const setSpecReview = useMutation({
    mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setSpecReview(name, on),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const setSandbox = useMutation({
    mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setSandbox(name, on),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const removeGroup = useMutation({
    mutationFn: ({ name, groupId }: { name: string; groupId: string }) => api.removeGroup(name, groupId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  return { openPolicy, setSpecReview, setSandbox, removeGroup };
}

// onCreated はツリーを取り直してから呼ぶ。待つあいだにダイアログを閉じていても呼ぶ
export function useCreateWorkspace(onCreated: (name: string) => void) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (name: string) => api.createWorkspace(name),
    onSuccess: async (_, name) => {
      await refresh();
      onCreated(name);
    },
  });
}

// 表示名を変える。name は作ったときの名前。onRenamed はツリーを取り直してから呼ぶ
export function useRenameWorkspace(name: string, onRenamed: () => void) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (title: string) => api.renameWorkspace(name, title),
    onSuccess: async () => {
      await refresh();
      onRenamed();
    },
  });
}

// 途中で失敗しても、そこまでに閉じたタスクは閉じたまま。ツリーと妨げを調べ直す(終わるまで押せないままにする)
function useRefreshClosing() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.tree }),
      queryClient.invalidateQueries({ queryKey: queryKeys.closeChecks }),
    ]);
}

// 渡したタスクを順に閉じる
export function useCloseTasks() {
  const { api } = useApp();
  const refresh = useRefreshClosing();
  return useMutation({
    mutationFn: async (taskIds: string[]) => {
      for (const id of taskIds) await api.closeTask(id);
    },
    onSettled: refresh,
  });
}

type CloseWorkspaceInput = {
  // 先に消すタスク。discard は、残っている変更ごと破棄するか
  tasks: { id: string; discard: boolean }[];
  removeDir: boolean;
};

// タスクを全部消してからワークスペースを閉じる。onClosed はツリーを取り直してから呼ぶ
export function useCloseWorkspace(name: string, onClosed: () => void) {
  const { api } = useApp();
  const refreshTree = useRefreshTree();
  const refreshClosing = useRefreshClosing();
  return useMutation({
    mutationFn: async ({ tasks, removeDir }: CloseWorkspaceInput) => {
      for (const t of tasks) await (t.discard ? api.discardTask(t.id) : api.closeTask(t.id));
      return api.closeWorkspace(name, removeDir);
    },
    onSuccess: async (result) => {
      if (result.dirKept) showNotice(`${result.dir} にほかのファイルがあるため、ディレクトリは残しました`);
      await refreshTree();
      onClosed();
    },
    onError: refreshClosing,
  });
}

// グループを作るか(groupId が無い)、名前を変える。name はワークスペースの作ったときの名前
export function useSaveGroup(name: string, onSaved: (groupId: string) => void) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: async ({ groupId, title }: { groupId?: string; title: string }) => {
      if (groupId === undefined) return (await api.createGroup(name, title)).id;
      await api.renameGroup(name, groupId, title);
      return groupId;
    },
    onSuccess: async (id) => {
      await refresh();
      onSaved(id);
    },
  });
}
