import { useMutation } from "@tanstack/react-query";
import type { ChoiceView, CreateTaskInput, SpawnChoiceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice } from "../../app/notice";
import { useRefreshTree } from "../workspace/useTree";

// 確かめずにすぐ行う操作。失敗は通知に出す
export function useTaskActions() {
  const { api } = useApp();
  const refresh = useRefreshTree();
  const archive = useMutation({
    mutationFn: (taskId: string) => api.archiveTask(taskId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const restore = useMutation({
    mutationFn: (taskId: string) => api.restoreTask(taskId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const closeAgent = useMutation({
    mutationFn: (agentId: string) => api.closeAgent(agentId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const reopenAgent = useMutation({
    mutationFn: (agentId: string) => api.reopenAgent(agentId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  const move = useMutation({
    mutationFn: ({ taskId, groupId }: { taskId: string; groupId: string }) => api.moveTask(taskId, groupId),
    onSuccess: () => void refresh(),
    onError: showErrorNotice,
  });
  return { archive, restore, closeAgent, reopenAgent, move };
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

// 会話の AI とモデルとエフォートを変える。その会話だけに効く
export function useSetModel(agentId: string) {
  const { api } = useApp();
  return useChoose((choice: ChoiceView) => api.setModel(agentId, choice));
}

// タスクの、これから作るエージェント用の AI とモデルとエフォートを変える
export function useSetSpawnModel(taskId: string) {
  const { api } = useApp();
  return useChoose((choice: SpawnChoiceView) => api.setSpawnModel(taskId, choice));
}

function useChoose<C>(mutationFn: (choice: C) => Promise<void>) {
  const refresh = useRefreshTree();
  // 新しい値が出るまで待つ。断られたのは画面の値が古いときなので、失敗しても取り直す
  return useMutation({ mutationFn, onSettled: refresh, onError: showErrorNotice });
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
