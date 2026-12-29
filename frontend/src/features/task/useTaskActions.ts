import { useMutation } from "@tanstack/react-query";
import type { CreateTaskInput, ModelChoiceInput } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice } from "../../app/notice";
import { useRefreshTree } from "../workspace/useTree";

// 確かめずにすぐ行う操作。失敗は通知に出す。
// 返事を待つあいだに別の PC へ移っても始めた PC を取り直すよう、refresh は始めたときのものを使う
export function useTaskActions() {
  const { api } = useApp();
  const refresh = useRefreshTree();
  const archive = useMutation({
    mutationFn: (taskId: string) => api.archiveTask(taskId),
    onMutate: () => refresh,
    onSuccess: (_, __, refreshStarted) => void refreshStarted(),
    onError: showErrorNotice,
  });
  const restore = useMutation({
    mutationFn: (taskId: string) => api.restoreTask(taskId),
    onMutate: () => refresh,
    onSuccess: (_, __, refreshStarted) => void refreshStarted(),
    onError: showErrorNotice,
  });
  const closeAgent = useMutation({
    mutationFn: (agentId: string) => api.closeAgent(agentId),
    onMutate: () => refresh,
    onSuccess: (_, __, refreshStarted) => void refreshStarted(),
    onError: showErrorNotice,
  });
  const reopenAgent = useMutation({
    mutationFn: (agentId: string) => api.reopenAgent(agentId),
    onMutate: () => refresh,
    onSuccess: (_, __, refreshStarted) => void refreshStarted(),
    onError: showErrorNotice,
  });
  return { archive, restore, closeAgent, reopenAgent };
}

export function useCreateTask() {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => api.createTask(input),
    // 最初の指示を送れずに失敗しても、タスクは作られていることがあるので、成否によらず取り直す
    onSettled: refresh,
  });
}

export function useRenameTask(taskId: string) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (title: string) => api.renameTask(taskId, title),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
}

export function useSetModel(taskId: string) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (choice: ModelChoiceInput) => api.setModel(taskId, choice),
    // 取り直すまで待つ。待たずに続けて選ぶと、古いもう片方の値で上書きする
    onSuccess: refresh,
    onError: showErrorNotice,
  });
}

// タスクを消す。mutate には、未コミット・未 push の変更ごと破棄するかを渡す。onClosed はツリーを取り直してから呼ぶ
export function useCloseTask(
  taskId: string,
  { onClosed, onError }: { onClosed: () => void; onError: () => Promise<unknown> },
) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: (discard: boolean) => (discard ? api.discardTask(taskId) : api.closeTask(taskId)),
    onSuccess: async () => {
      await refresh();
      onClosed();
    },
    onError,
  });
}
