import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentView, MachineView, TaskView } from "../api/client";
import { leadOf, resolveSeen } from "../features/workspace/lastSeen";
import { useDoneTasks } from "../features/workspace/useDoneTasks";
import { useLastSeen } from "../features/workspace/useLastSeen";
import { useTrees } from "../features/workspace/useTree";
import type { OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { isLocal, isOnline, localMachine } from "./machines";
import { useAgentEvents, useRemoteEvents } from "./useAgentEvents";
import { useMachines } from "./useMachines";
import { useWindowFocused } from "./useWindowFocused";

// 最後に見ていた PC がどれか、まだ分からないあいだの代わり(一覧の答えを待っている)
const unknownMachine = (id: string): MachineView => ({
  id,
  kind: "remote",
  name: "",
  via: "",
  state: "connecting",
  version: "",
});

// いま出す PC・ワークスペース・タスク・エージェントを決め、切り替える。シェルで 1 回だけ使う。
// 「最後に見ていたもの」をツリーから毎回引いて決める(状態の変化を取りこぼさない)
export function useViewing() {
  const { apiOf } = useApp();
  const { machines, pending } = useMachines();
  const trees = useTrees(machines);
  const { lastMachine, seenOf, seeMachine, seeTask, seeWorkspace, leaveWorkspace } = useLastSeen();
  // 通知から開く会話と確認。その確認まで送り終えるか、自分で会話を選んだら捨てる
  const [openTarget, setOpenTarget] = useState<(OpenTarget & { machine: string }) | null>(null);
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  const openNotice = (machineId: string, target: OpenTarget) => {
    setOpenTarget({ ...target, machine: machineId });
    // 別のタスクへ移ると名前を変える欄が消えるので、変えている途中の印も外す(⌘1〜⌘5 と同じ)
    setRenamingTaskId((id) => (id === target.taskId && machineId === machine.id ? id : null));
  };
  useAgentEvents((target) => openNotice(localMachine, target));
  // 手元以外の PC につながった回数
  const [connections, setConnections] = useState(0);
  useRemoteEvents({
    onConnected: () => setConnections((n) => n + 1),
    onOpen: (machineId, target) => {
      // もうつなぐ相手でない PC の通知は、開くものが無い
      if (pending || machines.some((m) => m.id === machineId)) openNotice(machineId, target);
    },
  });

  // 最後に見ていた PC。つながっていなくても別の PC へは移さず、一覧から無くなっていたら手元にする
  const unknown = useMemo(() => unknownMachine(lastMachine), [lastMachine]);
  const machine = machines.find((m) => m.id === lastMachine) ?? (pending ? unknown : machines[0]);
  const current = trees.find((t) => t.machine.id === machine.id);
  const { workspace, task, agent } = resolveSeen(current?.workspaces ?? [], seenOf(machine.id));
  const windowFocused = useWindowFocused();
  // 完了を消すのは、窓が前面で、タスクを押すと開く会話(リード)を出しているとき
  const seeing = windowFocused && task && agent && agent.id === leadOf(task)?.id;
  const doneTasksOf = useDoneTasks(
    useMemo(() => trees.map((t) => ({ machine: t.machine.id, workspaces: t.tree.data })), [trees]),
    seeing ? { machine: machine.id, taskId: task.id } : null,
  );
  const workspaceName = workspace?.name ?? null;

  // 通知の会話に切り替える。ツリーにまだ無ければ(起動した直後や、増えたばかりのエージェント)、
  // 取り直して出るまで待つ。手元以外の PC は切れていて長く待つことがあるので、先にその PC へ移って状態を見せる。
  // 開いているダイアログは入力中かもしれないので閉じない
  const targetWorkspaces = trees.find((t) => t.machine.id === openTarget?.machine)?.workspaces;
  useEffect(() => {
    if (!openTarget || !targetWorkspaces) return;
    const t = targetWorkspaces.flatMap((w) => w.tasks).find((x) => x.id === openTarget.taskId);
    const a = t?.agents.find((x) => x.id === openTarget.agentId);
    if (t && a) seeTask(openTarget.machine, t, a);
    else if (openTarget.machine !== localMachine) seeMachine(openTarget.machine);
  }, [openTarget, targetWorkspaces, seeTask, seeMachine]);
  const clearOpenTarget = useCallback(() => setOpenTarget(null), []);

  // 出している会話を、その PC のバックエンドに伝える。失敗や、続けて呼んだときの順の入れ替わりは、通知が 1 つ余分に出るか
  // 出ないだけなので、画面には出さない。
  // 手元以外の PC はこの窓が前面かを知らないので、後ろにあるあいだは何も見ていないと伝える。相手は接続ごとに覚えるので、
  // つなぎ直したら(connections)送り直す
  const local = isLocal(machine);
  const viewingAgentId = local || windowFocused ? (agent?.id ?? "") : "";
  const reachable = isOnline(machine);
  const connection = local ? 0 : connections;
  const toldMachine = useRef(machine.id);
  useEffect(() => {
    const tell = (id: string, agentId: string) =>
      void apiOf(id)
        .setViewing(agentId)
        .catch(() => {});
    if (toldMachine.current !== machine.id) tell(toldMachine.current, "");
    toldMachine.current = machine.id;
    if (reachable) tell(machine.id, viewingAgentId);
  }, [apiOf, machine.id, viewingAgentId, reachable, connection]);

  // 利用者の操作で会話を切り替える。通知の確認が出ないままでも、後で会話やフォーカスを奪わないようにする
  const openAgent = (machineId: string, t: TaskView, a: AgentView | null) => {
    setOpenTarget(null);
    if (machineId !== machine.id) setRenamingTaskId(null);
    seeTask(machineId, t, a);
  };
  const openTask = (machineId: string, t: TaskView) => openAgent(machineId, t, leadOf(t));

  // ⌘1〜⌘5 では名前を変える欄がフォーカスを失わずに消えるので、変えている途中の印もここで外す
  const selectWorkspace = useCallback(
    (machineId: string, name: string) => {
      setOpenTarget(null);
      seeWorkspace(machineId, name);
      if (machineId !== machine.id || name !== workspaceName) setRenamingTaskId(null);
    },
    [seeWorkspace, machine.id, workspaceName],
  );

  // 閉じたワークスペースから離れる。その PC の残りの先頭を見ていることにする。後で同じ名前で作ったものへ、勝手に移らない
  const leaveClosedWorkspace = (machineId: string, name: string) => {
    const next = trees.find((t) => t.machine.id === machineId)?.workspaces.find((w) => w.name !== name);
    if (next) leaveWorkspace(machineId, name, next.name);
  };

  // 名前を変える欄は会話の見出しに出るので、先にそのタスクを開く
  const startRename = (t: TaskView) => {
    if (t.id !== task?.id) openTask(machine.id, t);
    setRenamingTaskId(t.id);
  };
  const endRename = () => setRenamingTaskId(null);

  return {
    machine,
    trees,
    // 見ている PC のツリー。PC の一覧を待っているあいだは undefined
    tree: current?.tree,
    workspace,
    task,
    agent,
    doneTaskIds: doneTasksOf(machine.id),
    // 出している会話で、通知から送る確認
    focusRequestId:
      openTarget?.machine === machine.id && openTarget.agentId === agent?.id ? openTarget.requestId : null,
    clearOpenTarget,
    openAgent,
    openTask,
    selectWorkspace,
    leaveClosedWorkspace,
    renamingTaskId,
    startRename,
    endRename,
  };
}
