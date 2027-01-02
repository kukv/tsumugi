import { Plus, Search } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { keyLabel } from "../../app/platform";
import type { DialogTarget } from "../../app/useShellDialog";
import { cx } from "../../ui/cx";
import { drag, noDrag } from "../../ui/drag";
import { fieldClass } from "../../ui/field";
import { isComposing } from "../../ui/keys";
import type { RemoteTarget } from "../remote/OpenedRemote";
import { RemoteTasks } from "../remote/RemoteTasks";
import type { AgentActions } from "../task/AgentMenu";
import type { TaskActions } from "../task/TaskMenu";
import { PlanUsage } from "./PlanUsage";
import { focusRing } from "./SidebarRow";
import { filterWorkspaces } from "./taskSections";
import { useCollapsed } from "./useCollapsed";
import { useCurrentWorks } from "./useCurrentWorks";
import { useWorkspaceActions } from "./useWorkspaceActions";
import { workspaceColors } from "./workspaceOrder";
import { WorkspaceSection } from "./WorkspaceSection";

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
  filterRef: RefObject<HTMLInputElement>;
  // 増えるたびに、今の会話の行が見える所まで親を開いて送る
  revealSeq: number;
  // 一覧が画面に出ているか
  visible: boolean;
  // 上端の左端から絞り込みまでの余白(px)。信号ボタンと開閉のボタンの分
  headerStart: number;
  // 対応待ちを出している間の中身。あるあいだは、絞り込みの代わりに見出しを出す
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

// 全ワークスペースのタスクの一覧。上端に絞り込み、下にプランの使用率と版。
// 窓の地に直接置き、ツリーは受け取るだけで、取得は Shell が行う
export function TaskList({
  workspaces,
  ready,
  currentWorkspace,
  selectedRemote,
  onSelectRemote,
  remote,
  filterRef,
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
  const { version, platform } = useApp();
  const works = useCurrentWorks();
  const { removeGroup } = useWorkspaceActions();
  const { isCollapsed, toggle, expand } = useCollapsed();
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<string[]>([]);
  const isOpened = (key: string) => opened.includes(key);
  const toggleOpened = (key: string) =>
    setOpened((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  // 絞り込みに当たるタスクのある相手の PC
  const [matchedPeers, setMatchedPeers] = useState<string[]>([]);
  const onPeerMatch = useCallback(
    (id: string, matched: boolean) =>
      setMatchedPeers((prev) => {
        if (prev.includes(id) === matched) return prev;
        return matched ? [...prev, id] : prev.filter((x) => x !== id);
      }),
    [],
  );
  const { selectedTaskId, selectedAgentId } = rows;
  const filtering = query.trim() !== "";
  const shown = filterWorkspaces(workspaces, query);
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
  // 行き先が絞り込みで隠れていれば、絞り込みを消す。effect でなく描画中に合わせる
  const [seenSeq, setSeenSeq] = useState(revealSeq);
  if (seenSeq !== revealSeq) {
    setSeenSeq(revealSeq);
    const hit = filterWorkspaces(workspaces, query).find((w) => w.name === currentWorkspace);
    if (!hit || (selectedTaskId !== null && !hit.tasks.some((t) => t.id === selectedTaskId))) setQuery("");
  }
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

  return (
    <>
      <div style={{ ...drag, paddingLeft: headerStart }} className="flex h-[52px] shrink-0 items-center pt-0.5 pr-10">
        {waiting ? (
          <h2 className="m-0 truncate text-ui font-semibold">対応待ち</h2>
        ) : (
          <div style={noDrag} className="relative min-w-0 flex-1">
            <Search aria-hidden="true" className="absolute top-1.5 left-2 size-3.5 text-ink-sub" strokeWidth={1.8} />
            <input
              ref={filterRef}
              aria-label="絞り込み"
              placeholder={`絞り込み（${keyLabel(platform, "O")}）`}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || query === "" || isComposing(e.nativeEvent)) return;
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }}
              className={cx(fieldClass(false), "h-7 pr-2 pl-7")}
            />
          </div>
        )}
      </div>
      {waiting && <div className="min-h-0 flex-1 overflow-y-auto px-2 py-0.5">{waiting}</div>}
      {/* 対応待ちの間も外さず、開閉した欄と送った位置を保つ */}
      <ul
        ref={list}
        hidden={!!waiting}
        className="m-0 flex min-h-0 flex-1 list-none flex-col gap-px overflow-y-auto px-2 py-0.5"
      >
        {shown.map((workspace) => {
          const index = workspaces.findIndex((w) => w.name === workspace.name);
          return (
            <WorkspaceSection
              key={workspace.name}
              workspace={workspace}
              index={index}
              color={colors[index]}
              current={!selectedRemote && workspace.name === currentWorkspace}
              hasGroups={workspaces[index].groups.length > 0}
              filtering={filtering}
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
        {!filtering && (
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
        )}
        {remote && (
          <RemoteTasks selected={selectedRemote} onOpen={onSelectRemote} query={query} onMatch={onPeerMatch} />
        )}
        {filtering && shown.length === 0 && matchedPeers.length === 0 && (
          <li className="px-2 py-1 text-ink-sub">見つかりません</li>
        )}
      </ul>
      <PlanUsage />
      <p className="m-0 shrink-0 px-4 py-2 text-2xs text-ink-sub">{version}</p>
    </>
  );
}
