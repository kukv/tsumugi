import { useQuery } from "@tanstack/react-query";
import type { CurrentWorkView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

const none: ReadonlyMap<string, CurrentWorkView> = new Map();

// 今やっていることを、エージェントの ID の表で返す。取れなければ空(2 段目を出さない)
export function useCurrentWorks(): ReadonlyMap<string, CurrentWorkView> {
  const { api } = useApp();
  const works = useQuery({
    queryKey: queryKeys.currentWorks,
    queryFn: () => api.currentWorks(),
    select: (list) => new Map(list.map((w) => [w.agentId, w])),
  });
  return works.data ?? none;
}
