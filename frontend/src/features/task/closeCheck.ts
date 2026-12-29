import type { Api } from "../../api/client";
import { queryKeys } from "../../app/queryKeys";

// タスクを消すのを妨げるもの。開くたびに worktree の今の様子を調べ直す(残しておかない)
export function closeCheckQuery(api: Api, taskId: string) {
  return { queryKey: queryKeys.closeCheck(taskId), queryFn: () => api.checkClose(taskId), gcTime: 0, staleTime: 0 };
}
