import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type AgentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { useRefreshTree } from "../workspace/useTree";
import { Blockers } from "./Blockers";
import { deleteCheckQuery } from "./closeCheck";

type Props = {
  // 消すエージェント(クローズ済み)。1 体以上
  agents: AgentView[];
  onOpenChange: (open: boolean) => void;
};

// クローズ済みのエージェントを消す。失う変更があれば一覧を出し、破棄を選んだときだけ消す。
// 未 push のコミットだけなら、ローカルのブランチに残ることを伝えて消す
export function DeleteAgentsDialog({ agents, onOpenChange }: Props) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  const queryClient = useQueryClient();
  // 消しているあいだはツリーから減っていくので、押したときのものを出したままにする
  const [removingAgents, setRemovingAgents] = useState<AgentView[] | null>(null);
  const targets = removingAgents ?? agents;
  const check = useQuery(
    deleteCheckQuery(
      api,
      targets.map((a) => a.id),
    ),
  );
  const remains = check.data ?? [];
  const blocked = remains.filter((r) => !r.disposable);
  const free = remains.filter((r) => r.disposable);
  const unpushed = free.reduce((sum, r) => sum + r.unpushed, 0);
  const recheck = () => queryClient.invalidateQueries({ queryKey: queryKeys.deleteCheck([]) });
  const remove = useMutation({
    // 変更の無いものは、破棄を選んでも、ローカルのブランチを残す消し方にする
    mutationFn: async (discard: boolean) => {
      const ids = (rs: typeof remains) => rs.map((r) => r.agentId);
      const kept = free.length > 0 ? await api.deleteAgents(ids(free), false) : [];
      if (discard) await api.deleteAgents(ids(blocked), true);
      return kept;
    },
    onMutate: () => setRemovingAgents(agents),
    onSuccess: async (kept) => {
      await refresh();
      if (kept.length === 0) {
        onOpenChange(false);
        return;
      }
      // 確認のあとに変更が増えたものは、消さずに残っている。その一覧を出し直す
      await recheck();
    },
    // 一部だけ消えていることがある
    onError: async () => {
      await refresh();
      await recheck();
    },
    onSettled: () => setRemovingAgents(null),
  });
  // サイドバーの調べた結果を先に出すことがあるので、調べ直すまで押させない
  const busy = remove.isPending || check.isFetching;
  const removing = (discard: boolean) => remove.isPending && remove.variables === discard;

  let body;
  if (check.isPending) {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner label="確認中" />
      </div>
    );
  } else if (check.isError) {
    body = (
      <ErrorState
        message={errorMessage(check.error)}
        onRetry={() => void check.refetch()}
        retrying={check.isFetching}
      />
    );
  } else {
    const what = targets.length === 1 ? targets[0].title : `クローズ済みの ${targets.length} 体`;
    body = (
      <>
        <p className="m-0">
          {what} を削除します。worktree と会話を削除し、元に戻せません。push 済みのブランチと PR は残ります。
        </p>
        {unpushed > 0 && <p className="m-0">未 push のコミット {unpushed} 件は、ローカルのブランチに残ります。</p>}
        {blocked.length > 0 && (
          <>
            <p className="m-0">「破棄して削除」を選ぶと、次の変更をローカルのブランチごと破棄します。</p>
            <Blockers
              blockers={targets.flatMap((a) => {
                const r = blocked.find((x) => x.agentId === a.id);
                return r ? [{ ...r, agent: a.title, worktree: a.worktree }] : [];
              })}
            />
          </>
        )}
      </>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="エージェントを削除"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          {check.isSuccess && free.length > 0 && (
            <Button
              variant={blocked.length > 0 ? "secondary" : "danger"}
              loading={removing(false)}
              disabled={busy}
              onClick={() => remove.mutate(false)}
            >
              {blocked.length > 0 ? "変更のないものだけ削除" : "削除"}
            </Button>
          )}
          {check.isSuccess && blocked.length > 0 && (
            <Button variant="danger" loading={removing(true)} disabled={busy} onClick={() => remove.mutate(true)}>
              破棄して削除
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {body}
        {remove.isError && <ErrorText>{errorMessage(remove.error)}</ErrorText>}
      </div>
    </Dialog>
  );
}
