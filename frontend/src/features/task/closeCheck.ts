import type { Api, BlockerView } from "../../api/client";
import { queryKeys } from "../../app/queryKeys";

export const submoduleWarning =
  "サブモジュールの中の変更は確かめていません。コミットや push をしていない変更があると、失われます。";

// 未コミットか未 push があるか。サブモジュールの注意だけの worktree は、変更ありにしない
export const hasChanges = (b: BlockerView) => b.uncommitted.length > 0 || b.unpushed > 0;

// タスクを消すのを妨げるもの。開くたびに worktree の今の様子を調べ直す(残しておかない)
export function closeCheckQuery(api: Api, taskId: string) {
  return { queryKey: queryKeys.closeCheck(taskId), queryFn: () => api.checkClose(taskId), gcTime: 0, staleTime: 0 };
}

// クローズ済みのエージェントを消す前に、worktree に残る変更。closeCheckQuery と同じく、残しておかない
export function deleteCheckQuery(api: Api, agentIds: string[]) {
  return {
    queryKey: queryKeys.deleteCheck(agentIds),
    queryFn: () => api.checkDeleteAgents(agentIds),
    gcTime: 0,
    staleTime: 0,
  };
}
