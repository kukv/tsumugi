import type { AppContext } from "../../app/AppProviders";

// タスクを消すのを妨げるもの。開くたびに worktree の今の様子を調べ直す(残しておかない)
export function closeCheckQuery({ api, keys }: Pick<AppContext, "api" | "keys">, taskId: string) {
  return { queryKey: keys.closeCheck(taskId), queryFn: () => api.checkClose(taskId), gcTime: 0, staleTime: 0 };
}
