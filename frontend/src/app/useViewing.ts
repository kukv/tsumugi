import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentView, TaskView } from "../api/client";
import type { RemoteTarget } from "../features/remote/OpenedRemote";
import { leadOf, resolveSeen } from "../features/workspace/lastSeen";
import { useDoneTasks } from "../features/workspace/useDoneTasks";
import { useLastSeen } from "../features/workspace/useLastSeen";
import { useTree } from "../features/workspace/useTree";
import type { OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { useAgentEvents } from "./useAgentEvents";
import { useWindowFocused } from "./useWindowFocused";

// いま出すワークスペース・タスク・エージェントを決め、切り替える。シェルで 1 回だけ使う。
// 「最後に見ていたもの」をツリーから毎回引いて決める(状態の変化を取りこぼさない)
export function useViewing() {
  const { api } = useApp();
  const tree = useTree();
  const { seen, seeTask, seeWorkspace, leaveWorkspace } = useLastSeen();
  // 通知から開く会話と確認。その確認まで送り終えるか、自分で会話を選んだら捨てる
  const [openTarget, setOpenTarget] = useState<OpenTarget | null>(null);
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  // 開いている相手の会話。保存せず、手元の「最後に見ていたもの」にも書かない。無ければ手元の会話
  const [remoteTarget, setRemoteTarget] = useState<RemoteTarget | null>(null);
  // 増えるたびに、一覧が今の会話の行まで親を開いて送る
  const [revealSeq, setRevealSeq] = useState(0);
  const reveal = useCallback(() => setRevealSeq((n) => n + 1), []);
  const revealed = useRef<OpenTarget | null>(null);
  useAgentEvents((target) => {
    setOpenTarget(target);
    // 別のタスクへ移ると名前を変える欄が消えるので、変えている途中の印も外す(⌘1〜⌘5 と同じ)
    setRenamingTaskId((id) => (id === target.taskId ? id : null));
  });

  const workspaces = useMemo(() => tree.data ?? [], [tree.data]);
  const { workspace, task, agent } = useMemo(() => resolveSeen(workspaces, seen), [workspaces, seen]);
  // 通知では、手元がその会話に変わってから相手の会話を離れる。先に離れると、間の描画で前の手元の会話を見たことになる。
  // effect でなく描画中に合わせるので、間の描画は出ない
  if (remoteTarget && openTarget && openTarget.agentId === agent?.id) setRemoteTarget(null);
  const windowFocused = useWindowFocused();
  // 完了を消すのは、窓が前面で、タスクを押すと開く会話(リード)を出しているとき。相手の会話の間は手元を見ていない
  const viewingTaskId =
    !remoteTarget && windowFocused && task && agent && agent.id === leadOf(task)?.id ? task.id : null;
  const doneTaskIds = useDoneTasks(tree.data, viewingTaskId);
  const workspaceName = workspace?.name ?? null;

  // 通知の会話に切り替える。ツリーにまだ無ければ(起動した直後や、増えたばかりのエージェント)、取り直して出るまで待つ。
  // 開いているダイアログは入力中かもしれないので閉じない
  useEffect(() => {
    const t = workspaces.flatMap((w) => w.tasks).find((x) => x.id === openTarget?.taskId);
    const a = t?.agents.find((x) => x.id === openTarget?.agentId);
    if (!t || !a) return;
    seeTask(t, a);
    // ツリーを取り直すたびには開き直さない
    if (revealed.current === openTarget) return;
    revealed.current = openTarget;
    reveal();
  }, [openTarget, workspaces, seeTask, reveal]);
  const clearOpenTarget = useCallback(() => setOpenTarget(null), []);

  // 出している会話をバックエンドに伝える。失敗や、続けて呼んだときの順の入れ替わりは、通知が 1 つ余分に出るか
  // 出ないだけなので、画面には出さない
  const viewingAgentId = remoteTarget ? "" : (agent?.id ?? "");
  useEffect(() => {
    api.setViewing(viewingAgentId).catch(() => {});
  }, [api, viewingAgentId]);

  // 利用者の操作で会話を切り替える。通知の確認が出ないままでも、後で会話やフォーカスを奪わないようにする
  const openAgent = (t: TaskView, a: AgentView | null) => {
    setOpenTarget(null);
    setRemoteTarget(null);
    seeTask(t, a);
  };
  const openTask = (t: TaskView) => openAgent(t, leadOf(t));

  // ⌘1〜⌘5 では名前を変える欄がフォーカスを失わずに消えるので、変えている途中の印もここで外す
  const selectWorkspace = useCallback(
    (name: string) => {
      setOpenTarget(null);
      setRemoteTarget(null);
      seeWorkspace(name);
      if (name !== workspaceName) setRenamingTaskId(null);
    },
    [seeWorkspace, workspaceName],
  );

  // 閉じたワークスペースから離れる。残りの先頭を見ていることにする。後で同じ名前で作ったものへ、勝手に移らない
  const leaveClosedWorkspace = (name: string) => {
    const next = workspaces.find((w) => w.name !== name);
    if (next) leaveWorkspace(name, next.name);
  };

  // 名前を変える欄は会話の見出しに出るので、先にそのタスクを開く
  const startRename = (t: TaskView) => {
    if (t.id !== task?.id) openTask(t);
    setRemoteTarget(null);
    setRenamingTaskId(t.id);
  };
  const endRename = () => setRenamingTaskId(null);

  // 名前を変える欄は、⌘1〜⌘5 と同じくフォーカスを失わずに消えるので、印も外す
  const openRemote = (target: RemoteTarget) => {
    setOpenTarget(null);
    setRenamingTaskId(null);
    setRemoteTarget(target);
  };
  const leaveRemote = () => {
    setOpenTarget(null);
    setRemoteTarget(null);
  };

  return {
    tree,
    workspaces,
    workspace,
    task,
    agent,
    doneTaskIds,
    revealSeq,
    reveal,
    // 出している会話で、通知から送る確認
    focusRequestId: openTarget && openTarget.agentId === agent?.id ? openTarget.requestId : null,
    clearOpenTarget,
    openAgent,
    openTask,
    selectWorkspace,
    leaveClosedWorkspace,
    renamingTaskId,
    startRename,
    endRename,
    remoteTarget,
    openRemote,
    leaveRemote,
  };
}
