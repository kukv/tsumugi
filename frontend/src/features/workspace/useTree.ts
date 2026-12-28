import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { MachineView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { isOnline } from "../../app/machines";
import { queryKeysFor } from "../../app/queryKeys";

// PC と、その PC のワークスペース
export type MachineWorkspaces = { machine: MachineView; workspaces: WorkspaceView[] };

type TreeQuery = UseQueryResult<WorkspaceView[]>;

// 1 台の PC の、ワークスペース → タスク → エージェント(いまの状態つき)
// workspaces は、まだ取れていなければ []
export type MachineTree = MachineWorkspaces & {
  tree: Pick<TreeQuery, "data" | "error" | "isPending" | "isError" | "isFetching" | "refetch">;
};

// 中身が変わらなければ前と同じ列を返せるよう、使う項目だけにする(モジュールに置いて、描くたびに作り直さない)
const pick = (results: TreeQuery[]): MachineTree["tree"][] =>
  results.map(({ data, error, isPending, isError, isFetching, refetch }) => ({
    data,
    error,
    isPending,
    isError,
    isFetching,
    refetch,
  }));

// PC ごとのツリー。agent:status で取り直す。
// つながっていない PC には聞かず、前に取れたものがあればそれを残す(切れても会話を読めるように)
export function useTrees(machines: MachineView[]): MachineTree[] {
  const { apiOf } = useApp();
  const trees = useQueries({
    queries: machines.map((machine) => ({
      queryKey: queryKeysFor(machine.id).tree,
      queryFn: () => apiOf(machine.id).tree(),
      enabled: isOnline(machine),
    })),
    combine: pick,
  });
  // PC が増えた直後の描画では、まだ trees に無いことがある
  return useMemo(
    () =>
      machines.flatMap((machine, i) =>
        trees[i] ? [{ machine, tree: trees[i], workspaces: trees[i].data ?? [] }] : [],
      ),
    [machines, trees],
  );
}

// 触っている PC のツリーを取り直す。返した Promise は、取り直し終えるまで待つときに使う
export function useRefreshTree(): () => Promise<void> {
  const { keys } = useApp();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: keys.tree });
}
