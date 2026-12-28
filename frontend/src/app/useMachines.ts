import { useQuery } from "@tanstack/react-query";
import type { MachineView } from "../api/client";
import { useApp } from "./AppProviders";
import { onlyLocal } from "./machines";
import { remoteKeys } from "./queryKeys";

const alone = [onlyLocal];

// 触れる PC。先頭は手元の PC。リモートの依存が無ければ手元の 1 台だけで、何も聞かない。
// 一覧を取れないあいだも、手元の PC は使えるようにする。pending は、まだ一度も答えが無いこと
export function useMachines(): { machines: MachineView[]; pending: boolean } {
  const { remote } = useApp();
  const query = useQuery({
    queryKey: remoteKeys.machines,
    queryFn: () => remote?.api.machines() ?? alone,
    enabled: remote !== undefined,
  });
  return { machines: query.data ?? alone, pending: remote !== undefined && query.isPending };
}
