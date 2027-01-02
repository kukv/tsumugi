import { Plus } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import type { DialogTarget } from "../../app/useShellDialog";
import { cx } from "../../ui/cx";
import { drag } from "../../ui/drag";
import type { RemoteTarget } from "../remote/OpenedRemote";
import { RemoteTasks } from "../remote/RemoteTasks";
import type { AgentActions } from "../task/AgentMenu";
import type { TaskActions } from "../task/TaskMenu";
import { PlanUsage } from "./PlanUsage";
import { focusRing } from "./SidebarRow";
import { useCollapsed } from "./useCollapsed";
import { useCurrentWorks } from "./useCurrentWorks";
import { useWorkspaceActions } from "./useWorkspaceActions";
import { workspaceColors } from "./workspaceOrder";
import { WorkspaceSection } from "./WorkspaceSection";

// 会話の無い行(グループ、アーカイブ済み)へ送る合図。新しいオブジェクトを渡すたびに送る
export type Jump = { workspace: string; row: string; archived: boolean };

type Props = {
  workspaces: WorkspaceView[];
  // ツリーをまだ取れていない(読み込み中・失敗)ときは偽
  ready: boolean;
  currentWorkspace: string | null;
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  doneTaskIds: string[];
  // 開いている相手の会話。開いている間、selectedTaskId と selectedAgentId は null で渡す
  selectedRemote: RemoteTarget | null;
  onSelectRemote: (target: RemoteTarget) => void;
  // リモート接続の設定がオンか。オフでは相手のタスクを問い合わせない
  remote: boolean;
  jump?: Jump | null;
  // 増えるたびに、今の会話の行が見える所まで親を開いて送る
  revealSeq: number;
  // 一覧が画面に出ているか
  visible: boolean;
  // 上端の左端から見出しまでの余白(px)。信号ボタンと開閉のボタンの分
  headerStart: number;
  // 対応待ちを出している間の中身。あるあいだは、上端に見出しを出す
  waiting?: ReactNode;
  onPickWorkspace: (name: string) => void;
  onNewTask: (workspace: string, groupId: string) => void;
  onNewWorkspace: () => void;
  onSelect: (task: TaskView, agent: AgentView | null) => void;
  onRestore: (task: TaskView) => void;
  onOpenDialog: (target: DialogTarget) => void;
  onOpenSettings: (name: string) => void;
} & TaskActions &
  AgentActions;

// 全ワークスペースのタスクの一覧。下にプランの使用率と版。
// 窓の地に直接置き、ツリーは受け取るだけで、取得は Shell が行う
export function TaskList({
  workspaces,
  ready,
  currentWorkspace,
  selectedRemote,
  onSelectRemote,
  remote,
  jump,
  revealSeq,
  visible,
  headerStart,
  waiting,
  onPickWorkspace,
  onNewTask,
  onNewWorkspace,
  onRestore,
  onOpenDialog,
  onOpenSettings,
  ...rows
}: Props) {
  const { version } = useApp();
  const works = useCurrentWorks();
  const { removeGroup } = useWorkspaceActions();
  const { isCollapsed, toggle, expand } = useCollapsed();
  const [opened, setOpened] = useState<string[]>([]);
  const isOpened = (key: string) => opened.includes(key);
  const toggleOpened = (key: string) =>
    setOpened((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const { selectedTaskId, selectedAgentId } = rows;
  // 名前を変えても色が変わらないよう、作ったときの名前で決める
  const colors = workspaceColors(workspaces.map((w) => w.name));

  // グループを移すと行が作り直されてフォーカスが消えるので、移った先の行へ戻す
  const moving = useRef<{ taskId: string; from: string } | null>(null);
  const onMove: TaskActions["onMove"] = (task, groupId) => {
    moving.current = { taskId: task.id, from: task.groupId };
    rows.onMove(task, groupId);
  };
  const onNewGroup: TaskActions["onNewGroup"] = (task) => {
    moving.current = { taskId: task.id, from: task.groupId };
    rows.onNewGroup(task);
  };

  const list = useRef<HTMLUListElement>(null);
  const findRow = (id: string) =>
    Array.from(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []).find(
      (el) => el.getAttribute("data-row") === id,
    );
  useEffect(() => {
    const move = moving.current;
    if (!move) return;
    const owner = workspaces.find((w) => w.tasks.some((t) => t.id === move.taskId));
    const task = owner?.tasks.find((t) => t.id === move.taskId);
    if (!owner || !task || task.groupId === move.from) return;
    const grouped = owner.groups.some((g) => g.id === task.groupId);
    const key = grouped ? `group:${task.groupId}` : `ungrouped:${owner.name}`;
    // 移った先がたたんであれば、開いてから戻る
    if (isCollapsed(key)) return expand(key);
    const row = findRow(`task:${task.id}`);
    if (!row) return;
    moving.current = null;
    // 別の場所を使い始めていたら、奪わない
    if (!document.activeElement || document.activeElement.matches("body, main")) row.focus();
  });

  const reveal = useRef(false);
  // 合図が来たときだけ開く(起動したときや、行を押したときは、たたみ方を変えない)
  useEffect(() => {
    if (revealSeq === 0) return;
    const target = workspaces.find((w) => w.name === currentWorkspace);
    if (!target) return;
    const task = target.tasks.find((t) => t.id === selectedTaskId);
    expand(`ws:${target.name}`);
    if (task) {
      const grouped = target.groups.some((g) => g.id === task.groupId);
      expand(grouped ? `group:${task.groupId}` : `ungrouped:${target.name}`);
    }
    reveal.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealSeq]);
  useEffect(() => {
    if (!reveal.current || !visible || waiting) return;
    const row = selectedTaskId
      ? (findRow(`agent:${selectedAgentId}`) ?? findRow(`task:${selectedTaskId}`))
      : findRow(`ws:${currentWorkspace}`);
    if (!row) return;
    reveal.current = false;
    row.scrollIntoView?.({ block: "nearest" });
  });

  // アーカイブ済みへの合図では、欄を開く。effect でなく描画中に合わせる
  const [seenJump, setSeenJump] = useState<Jump | null>(null);
  if (jump && seenJump !== jump) {
    setSeenJump(jump);
    const key = `archived:${jump.workspace}`;
    if (jump.archived && !opened.includes(key)) setOpened([...opened, key]);
  }
  const jumping = useRef<string | null>(null);
  useEffect(() => {
    if (!jump) return;
    expand(`ws:${jump.workspace}`);
    jumping.current = jump.row;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);
  useEffect(() => {
    if (!jumping.current || !visible || waiting) return;
    const row = findRow(jumping.current);
    if (!row) return;
    jumping.current = null;
    row.scrollIntoView?.({ block: "nearest" });
    row.focus();
  });

  return (
    <>
      {/* 上端のボタンは Shell が重ねる */}
      <div
        style={{ ...drag, paddingLeft: headerStart }}
        className="flex h-[52px] shrink-0 items-center pt-0.5 pr-[72px]"
      >
        {waiting && <h2 className="m-0 truncate text-ui font-semibold">対応待ち</h2>}
      </div>
      {waiting && <div className="min-h-0 flex-1 overflow-y-auto px-2 py-0.5">{waiting}</div>}
      {/* 対応待ちの間も外さず、開閉した欄と送った位置を保つ */}
      <ul
        ref={list}
        hidden={!!waiting}
        className="m-0 flex min-h-0 flex-1 list-none flex-col gap-px overflow-y-auto px-2 py-0.5"
      >
        {workspaces.map((workspace, index) => {
          return (
            <WorkspaceSection
              key={workspace.name}
              workspace={workspace}
              index={index}
              color={colors[index]}
              current={!selectedRemote && workspace.name === currentWorkspace}
              isCollapsed={isCollapsed}
              onToggle={toggle}
              rows={{ ...rows, onMove, onNewGroup, works, isOpened, toggleOpened }}
              onPick={onPickWorkspace}
              onNewTask={onNewTask}
              onOpenDialog={onOpenDialog}
              onOpenSettings={onOpenSettings}
              onRemoveGroup={(name, groupId) => removeGroup.mutate({ name, groupId })}
              onRestore={onRestore}
            />
          );
        })}
        <li className="shrink-0">
          <button
            type="button"
            disabled={!ready}
            onClick={(e) => {
              e.currentTarget.focus();
              onNewWorkspace();
            }}
            className={cx(
              "flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-ink-sub hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50",
              focusRing,
            )}
          >
            <Plus aria-hidden="true" className="size-4" strokeWidth={1.8} />
            新しいワークスペース
          </button>
        </li>
        {remote && <RemoteTasks selected={selectedRemote} onOpen={onSelectRemote} />}
      </ul>
      <PlanUsage />
      <p className="m-0 shrink-0 px-4 py-2 text-2xs text-ink-sub">{version}</p>
    </>
  );
}
