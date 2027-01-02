import { errorMessage } from "../../api/client";
import { useSettings } from "../settings/useSettings";
import { leadOf } from "../workspace/lastSeen";
import { RemoteConversation, RemoteConversationHeader } from "./RemoteConversation";
import type { RemoteDrafts } from "./remoteDrafts";
import { useRemoteStatus } from "./useRemote";
import { useDropGoneRemoteTasks, useRemoteTasks } from "./useRemoteTasks";

// サイドバーから開いている相手の会話。ID はどれも相手の PC のもの
export type RemoteTarget = {
  peerId: string;
  // 相手が覚えた相手から消えても、切れたことを名前で出せるように持つ
  peerName: string;
  taskId: string;
  // エージェントのいないタスクを開いたときは無い
  agentId: string | undefined;
};

// 相手とタスクとエージェントを、今の状態と一覧から引く
function useRemoteTarget({ peerId, peerName, taskId, agentId }: RemoteTarget) {
  const enabled = useSettings().data?.remote ?? false;
  const status = useRemoteStatus({ enabled });
  // 設定がオフなら、残っている状態は使わない
  const peers = enabled ? status.data?.peers : [];
  // サイドバーを閉じていても、切れた相手の一覧は捨てる
  useDropGoneRemoteTasks(peers);
  const peer = peers?.find((p) => p.id === peerId);
  const listed = !!peer?.connected && peer.canListTasks;
  const tasks = useRemoteTasks({ id: peerId, canListTasks: listed });
  const task = listed ? tasks.data?.flatMap((w) => w.tasks).find((t) => t.id === taskId) : undefined;
  const agent =
    agentId === undefined ? ((task && leadOf(task)) ?? undefined) : task?.agents.find((a) => a.id === agentId);
  // 一覧がまだ無い間は、タスクが無いとは言えない
  const listing =
    listed && !tasks.data
      ? {
          error: tasks.isError ? errorMessage(tasks.error) : undefined,
          retrying: tasks.isFetching,
          retry: () => void tasks.refetch({ cancelRefetch: false }),
        }
      : undefined;
  return { peerName: peer?.name ?? peerName, peer, listing, task, agent };
}

export function OpenedRemoteHeader({ target }: { target: RemoteTarget }) {
  return <RemoteConversationHeader {...useRemoteTarget(target)} />;
}

export function OpenedRemoteConversation({
  target,
  drafts,
  onLeave,
}: {
  target: RemoteTarget;
  drafts: RemoteDrafts;
  onLeave: () => void;
}) {
  return <RemoteConversation {...useRemoteTarget(target)} drafts={drafts} onLeave={onLeave} />;
}
