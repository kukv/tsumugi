import { FolderPlus, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type TaskView } from "../api/client";
import { AgentsPanel } from "../features/conversation/AgentsPanel";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { SettingsDialog } from "../features/settings/SettingsDialog";
import { CloseTaskDialog } from "../features/task/CloseTaskDialog";
import { NewTaskDialog } from "../features/task/NewTaskDialog";
import { PromoteTaskDialog } from "../features/task/PromoteTaskDialog";
import { CloseWorkspaceSheet } from "../features/workspace/CloseWorkspaceSheet";
import { NewWorkspaceDialog } from "../features/workspace/NewWorkspaceDialog";
import { Sidebar } from "../features/workspace/Sidebar";
import { useRecentWorkspaces } from "../features/workspace/useRecentWorkspaces";
import { useTree } from "../features/workspace/useTree";
import { orderWorkspaces, visibleWorkspaces } from "../features/workspace/workspaceOrder";
import { WorkspaceSwitcher } from "../features/workspace/WorkspaceSwitcher";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { EmptyState } from "../ui/EmptyState";
import { ErrorState } from "../ui/ErrorState";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { useAgentEvents } from "./useAgentEvents";
import { WarningBanner } from "./WarningBanner";

// 選んでいるワークスペースとタスクとエージェント。中身はツリーのクエリから毎回引く(状態の変化を取りこぼさない)
type Selection = { workspace: string | null; taskId: string | null; agentId: string | null };
type OpenDialog = "task" | "workspace" | "settings" | "switcher" | null;

// 見出しの帯はつかんで窓を動かせる。帯の中のボタンは押せるように外す
const drag = { "--wails-draggable": "drag" } as CSSProperties;
const noDrag = { "--wails-draggable": "no-drag" } as CSSProperties;

// 画面全体の枠。左にサイドバー、中央に会話のカード、右にエージェントの欄。何を出すかはここの state で決める
export function Shell() {
  useAgentEvents();
  const tree = useTree();
  const { recent, touch, forget } = useRecentWorkspaces();
  const [selection, setSelection] = useState<Selection>({ workspace: null, taskId: null, agentId: null });
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  const [promotingTaskId, setPromotingTaskId] = useState<string | null>(null);
  const [closingTaskId, setClosingTaskId] = useState<string | null>(null);
  // 閉じようとしているワークスペースの名前
  const [closingWorkspaceName, setClosingWorkspace] = useState<string | null>(null);
  const [sidebarShown, setSidebarShown] = useState(true);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const workspaces = useMemo(() => tree.data ?? [], [tree.data]);
  const shown = useMemo(() => visibleWorkspaces(workspaces, recent).shown, [workspaces, recent]);
  const tasks = workspaces.flatMap((w) => w.tasks);
  const task = tasks.find((t) => t.id === selection.taskId) ?? null;
  const agent = task?.agents.find((a) => a.id === selection.agentId) ?? null;
  const promotingTask = tasks.find((t) => t.id === promotingTaskId) ?? null;
  const closingTask = tasks.find((t) => t.id === closingTaskId) ?? null;
  const closingWorkspace = workspaces.find((w) => w.name === closingWorkspaceName) ?? null;

  // ワークスペースを替えたら、前のワークスペースのタスクの選択は外す。
  // ⌘1〜⌘5 では名前を変える欄がフォーカスを失わずに消えるので、変えている途中の印もここで外す
  const selectWorkspace = useCallback(
    (name: string) => {
      touch(name);
      if (selection.workspace === name) return;
      setSelection({ workspace: name, taskId: null, agentId: null });
      setRenamingTaskId(null);
    },
    [touch, selection.workspace],
  );

  // タスクを選ぶ。オーケストレーターがいればその会話、いなければ最初のエージェント(サイドバーで押したときと同じ)
  const openTask = (t: TaskView) => {
    touch(t.workspace);
    const agent = t.agents.find((a) => a.role === "orchestrator") ?? t.agents[0] ?? null;
    setSelection({ workspace: t.workspace, taskId: t.id, agentId: agent?.id ?? null });
  };

  // 選んでいたワークスペースが一覧に無い(起動した直後、または閉じた)ときは、切り替えの順で先頭を出す
  const workspace =
    workspaces.find((w) => w.name === selection.workspace)?.name ?? orderWorkspaces(workspaces, recent)[0]?.name ?? null;

  // 閉じて一覧から消えたワークスペースは、最近開いた順からも外す
  useEffect(() => {
    if (!tree.data) return;
    for (const name of recent) {
      if (!tree.data.some((w) => w.name === name)) forget(name);
    }
  }, [tree.data, recent, forget]);

  // ⌘⇧S でサイドバーの開閉、⌘O で切り替えの一覧、⌘1〜⌘5 で並んでいるアイコンへ。入力欄にいても効く。
  // ダイアログを開いている間は、その上に別のダイアログを重ねないよう何もしない
  const busy = dialog !== null || promotingTask !== null || closingTaskId !== null || closingWorkspace !== null;
  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        if (key === "s") {
          e.preventDefault();
          // サイドバーの中にフォーカスがあれば、消える前に開閉のボタンへ移す
          if (document.activeElement?.closest('[aria-label="ワークスペースとタスク"]')) toggleRef.current?.focus();
          setSidebarShown((v) => !v);
        }
        return;
      }
      if (key === "o") {
        e.preventDefault();
        setDialog("switcher");
        return;
      }
      const target = /^[1-5]$/.test(key) ? shown[Number(key) - 1] : undefined;
      if (target) {
        e.preventDefault();
        selectWorkspace(target.name);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, shown, selectWorkspace]);

  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

  let body;
  if (tree.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (tree.isError) {
    body = (
      <div className="flex flex-1 items-center justify-center p-6">
        <ErrorState message={errorMessage(tree.error)} onRetry={() => void tree.refetch()} retrying={tree.isFetching} />
      </div>
    );
  } else if (workspaces.length === 0) {
    body = (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<FolderPlus aria-hidden="true" className="size-7" strokeWidth={1.6} />}
          title="ワークスペースがありません"
          description="ワークスペースを作ると、その中にタスクを作れます。"
          action={
            <Button variant="secondary" onClick={() => setDialog("workspace")}>
              ワークスペースを作る
            </Button>
          }
        />
      </div>
    );
  } else if (task && agent) {
    body = <ConversationPane key={agent.id} agent={agent} />;
  } else {
    body = (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title={task ? "このタスクにはエージェントがいません" : "タスクかエージェントを選んでください"}
          description={task ? undefined : "左のサイドバーから選ぶと、ここに会話が出ます。"}
        />
      </div>
    );
  }

  return (
    <div className={cx("flex h-full gap-2 bg-ground p-2", sidebarShown && "pl-0")}>
      {sidebarShown && (
        <Sidebar
          workspaces={workspaces}
          ready={tree.isSuccess}
          recent={recent}
          selectedWorkspace={workspace}
          selectedTaskId={task?.id ?? null}
          selectedAgentId={agent?.id ?? null}
          onSelectWorkspace={selectWorkspace}
          onSelect={(t, a) => {
            touch(t.workspace);
            setSelection({ workspace: t.workspace, taskId: t.id, agentId: a?.id ?? null });
          }}
          onNewTask={() => setDialog("task")}
          onNewWorkspace={() => setDialog("workspace")}
          onOpenSwitcher={() => setDialog("switcher")}
          onCloseWorkspace={setClosingWorkspace}
          onSettings={() => setDialog("settings")}
        />
      )}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-pane bg-surface">
        {/* 会話の見出しの帯(高さ 46px。main.go の InvisibleTitleBarHeight と揃える)。
            サイドバーを隠しているときは、左の信号ボタンの場所を空ける */}
        <div
          style={drag}
          className={cx(
            "flex h-[46px] shrink-0 items-center gap-2.5 border-b border-line pr-4",
            sidebarShown ? "pl-2" : "pl-[76px]",
          )}
        >
          <IconButton
            size="sm"
            style={noDrag}
            ref={toggleRef}
            label="サイドバー"
            aria-pressed={sidebarShown}
            onClick={() => setSidebarShown((v) => !v)}
            icon={
              sidebarShown ? (
                <PanelLeftClose aria-hidden="true" className="size-4" strokeWidth={1.8} />
              ) : (
                <PanelLeftOpen aria-hidden="true" className="size-4" strokeWidth={1.8} />
              )
            }
          />
          {task && agent && (
            <ConversationHeader
              task={task}
              agent={agent}
              renaming={task.id === renamingTaskId}
              onRenameEnd={() => setRenamingTaskId(null)}
              onRename={(t) => setRenamingTaskId(t.id)}
              onAddAgent={(t) => setPromotingTaskId(t.id)}
              onClose={(t) => setClosingTaskId(t.id)}
            />
          )}
        </div>
        <WarningBanner />
        {body}
      </main>
      {/* エージェントの欄(幅 290px)。タスクを選んでいるときだけ出す */}
      {task && (
        <AgentsPanel
          task={task}
          currentAgentId={agent?.id ?? ""}
          onOpen={(a) => setSelection({ workspace: task.workspace, taskId: task.id, agentId: a.id })}
        />
      )}
      {/* ワークスペースが無いときは「新しいタスク」を押せないので、作る先の無いダイアログは出ない */}
      {workspace !== null && (
        <NewTaskDialog
          open={dialog === "task"}
          onOpenChange={closeDialog}
          workspace={workspace}
          onCreated={(t) => {
            touch(t.workspace);
            setSelection({ workspace: t.workspace, taskId: t.id, agentId: t.agents[0]?.id ?? null });
          }}
        />
      )}
      <NewWorkspaceDialog open={dialog === "workspace"} onOpenChange={closeDialog} />
      <SettingsDialog open={dialog === "settings"} onOpenChange={closeDialog} />
      <WorkspaceSwitcher
        open={dialog === "switcher"}
        // 「＋ 新しいワークスペース」は作るダイアログを開いてから一覧を閉じるので、一覧のときだけ閉じる
        onOpenChange={(open) => {
          if (!open) setDialog((d) => (d === "switcher" ? null : d));
        }}
        workspaces={workspaces}
        recent={recent}
        onPick={selectWorkspace}
        onNewWorkspace={() => setDialog("workspace")}
        onCloseWorkspace={setClosingWorkspace}
      />
      <CloseWorkspaceSheet
        workspace={closingWorkspace}
        onOpenChange={(open) => {
          if (!open) setClosingWorkspace(null);
        }}
        onOpenTask={openTask}
        onClosed={(name) => {
          forget(name);
          setClosingWorkspace(null);
          // 閉じたワークスペースの選択は外す。後で同じ名前で作ったものを選んだままにしない
          setSelection((s) => (s.workspace === name ? { workspace: null, taskId: null, agentId: null } : s));
        }}
      />
      <PromoteTaskDialog
        task={promotingTask}
        onOpenChange={(open) => {
          if (!open) setPromotingTaskId(null);
        }}
        onPromoted={openTask}
      />
      <CloseTaskDialog
        task={closingTask}
        onOpenChange={(open) => {
          if (!open) setClosingTaskId(null);
        }}
        onClosed={() => setSelection((s) => ({ ...s, taskId: null, agentId: null }))}
      />
    </div>
  );
}
