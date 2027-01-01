import { useMutation } from "@tanstack/react-query";
import type { AgentView, ChoiceView, CreateTaskInput } from "../../api/client";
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

// 会話のモデルとエフォートを変える。これから作るエージェント用を選ぶところがまだ無いので、リードの会話ではそちらも同じにする
export function useSetModel(agent: AgentView, taskId: string) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  return useMutation({
    mutationFn: async (choice: ChoiceView) => {
      await api.setModel(agent.id, choice);
      if (agent.role === "lead") await api.setSpawnModel(taskId, choice);
    },
    // 取り直すまで待つ。待たずに続けて選ぶと、古いもう片方の値で上書きする。
    // 途中で失敗しても、変わった分を出すために取り直す
    onSettled: refresh,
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
