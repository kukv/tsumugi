import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown, Inbox, ListPlus, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentView, errorMessage, type TaskView } from "../api/client";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { createDrafts } from "../features/conversation/drafts";
import { SidePanel } from "../features/conversation/SidePanel";
import { SettingsDialog } from "../features/settings/SettingsDialog";
import { ArchiveTaskDialog } from "../features/task/ArchiveTaskDialog";
import { CloseTaskDialog } from "../features/task/CloseTaskDialog";
import { NewTaskDialog } from "../features/task/NewTaskDialog";
import type { TaskActions } from "../features/task/TaskMenu";
import { CloseWorkspaceSheet } from "../features/workspace/CloseWorkspaceSheet";
import { leadOf, resolveSeen } from "../features/workspace/lastSeen";
import { NewWorkspaceDialog } from "../features/workspace/NewWorkspaceDialog";
import { PolicyDialog } from "../features/workspace/PolicyDialog";
import { RenameWorkspaceDialog } from "../features/workspace/RenameWorkspaceDialog";
import { Sidebar } from "../features/workspace/Sidebar";
import { taskActivity } from "../features/workspace/taskStatus";
import { useDoneTasks } from "../features/workspace/useDoneTasks";
import { useLastSeen } from "../features/workspace/useLastSeen";
import { useTree } from "../features/workspace/useTree";
import { WaitingMenu } from "../features/workspace/WaitingMenu";
import { shortcutCount, WorkspaceMenu } from "../features/workspace/WorkspaceMenu";
import { waitingMembers, workspaceColors } from "../features/workspace/workspaceOrder";
import { BarButton } from "../ui/BarButton";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { drag, noDrag } from "../ui/drag";
import { EmptyState } from "../ui/EmptyState";
import { ErrorState } from "../ui/ErrorState";
import { PopoverCounter } from "../ui/Popover";
import { Spinner } from "../ui/Spinner";
import { WorkspaceBadge } from "../ui/WorkspaceBadge";
import type { OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { showNotice } from "./notice";
import { isModShortcut, keyLabel } from "./platform";
import { useAgentEvents } from "./useAgentEvents";
import { useBlockFileDrop } from "./useBlockFileDrop";
import { useWindowFocused } from "./useWindowFocused";
import { WarningBanner } from "./WarningBanner";
import { useWindowFrame } from "./windowFrame";

type OpenDialog = "task" | "workspace" | "settings" | null;

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink";

// 画面全体の枠。左にサイドバー、中央に会話のカード、右にコンテキストの使用率と成果の欄。
// 見ているワークスペース・タスク・エージェントは「最後に見ていたもの」をツリーから毎回引いて決める(状態の変化を取りこぼさない)
export function Shell() {
  const { api, platform } = useApp();
  const tree = useTree();
  const { fullscreen, covered } = useWindowFrame();
  useBlockFileDrop();
  const { seen, seeTask, seeWorkspace, leaveWorkspace } = useLastSeen();
  // 通知から開く会話と確認。その確認まで送り終えるか、自分で会話を選んだら捨てる
  const [openTarget, setOpenTarget] = useState<OpenTarget | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  useAgentEvents((target) => {
    setOpenTarget(target);
    // 別のタスクへ移ると名前を変える欄が消えるので、変えている途中の印も外す(⌘1〜⌘5 と同じ)
    setRenamingTaskId((id) => (id === target.taskId ? id : null));
  });
  const [closingTaskId, setClosingTaskId] = useState<string | null>(null);
  const [archivingTaskId, setArchivingTaskId] = useState<string | null>(null);
  const [closingWorkspaceName, setClosingWorkspaceName] = useState<string | null>(null);
  const [renamingWorkspaceName, setRenamingWorkspaceName] = useState<string | null>(null);
  const [policyWorkspaceName, setPolicyWorkspaceName] = useState<string | null>(null);
  const [sidebarShown, setSidebarShown] = useState(true);
  // null はまだ選んでいない。既定では開いておく
  const [panelChoice, setPanelChoice] = useState<boolean | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [openMenus, setOpenMenus] = useState(0);
  const countMenus = useCallback((delta: number) => setOpenMenus((n) => n + delta), []);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const switcherRef = useRef<HTMLButtonElement>(null);
  // 会話の入力欄
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [drafts] = useState(createDrafts);
  const queryClient = useQueryClient();
  const openPolicy = useMutation({
    mutationFn: (name: string) => api.openPolicy(name),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  const setSpecReview = useMutation({
    mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setSpecReview(name, on),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });

  const setSandbox = useMutation({
    mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setSandbox(name, on),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });

  const archiveTask = useMutation({
    mutationFn: (taskId: string) => api.archiveTask(taskId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  const restoreTask = useMutation({
    mutationFn: (taskId: string) => api.restoreTask(taskId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });

  const workspaces = useMemo(() => tree.data ?? [], [tree.data]);
  const { workspace, task, agent } = useMemo(() => resolveSeen(workspaces, seen), [workspaces, seen]);
  const windowFocused = useWindowFocused();
  // 完了を消すのは、窓が前面で、タスクを押すと開く会話(リード)を出しているとき
  const viewingTaskId = windowFocused && task && agent && agent.id === leadOf(task)?.id ? task.id : null;
  const doneTaskIds = useDoneTasks(tree.data, viewingTaskId);
  const workspaceName = workspace?.name ?? null;
  const tasks = workspaces.flatMap((w) => w.tasks);
  const archivedTasks = workspaces.flatMap((w) => w.archivedTasks);
  const closingTask = [...tasks, ...archivedTasks].find((t) => t.id === closingTaskId) ?? null;
  const archivingTask = tasks.find((t) => t.id === archivingTaskId) ?? null;
  const closingWorkspace = workspaces.find((w) => w.name === closingWorkspaceName) ?? null;
  const renamingWorkspace = workspaces.find((w) => w.name === renamingWorkspaceName) ?? null;
  const policyWorkspace = workspaces.find((w) => w.name === policyWorkspaceName) ?? null;
  const panelShown = task !== null && (panelChoice ?? true);

  // 通知の会話に切り替える。ツリーにまだ無ければ(起動した直後や、増えたばかりのエージェント)、取り直して出るまで待つ。
  // 開いているダイアログは入力中かもしれないので閉じない
  useEffect(() => {
    const t = workspaces.flatMap((w) => w.tasks).find((x) => x.id === openTarget?.taskId);
    const a = t?.agents.find((x) => x.id === openTarget?.agentId);
    if (t && a) seeTask(t, a);
  }, [openTarget, workspaces, seeTask]);
  const clearOpenTarget = useCallback(() => setOpenTarget(null), []);

  // 出している会話をバックエンドに伝える。失敗や、続けて呼んだときの順の入れ替わりは、通知が 1 つ余分に出るか
  // 出ないだけなので、画面には出さない
  const viewingAgentId = agent?.id ?? "";
  useEffect(() => {
    api.setViewing(viewingAgentId).catch(() => {});
  }, [api, viewingAgentId]);

  // 利用者の操作で会話を切り替える。通知の確認が出ないままでも、後で会話やフォーカスを奪わないようにする
  const openAgent = (t: TaskView, a: AgentView | null) => {
    setOpenTarget(null);
    seeTask(t, a);
  };
  const openTask = (t: TaskView) => openAgent(t, leadOf(t));

  // ⌘1〜⌘5 では名前を変える欄がフォーカスを失わずに消えるので、変えている途中の印もここで外す
  const selectWorkspace = useCallback(
    (name: string) => {
      setOpenTarget(null);
      seeWorkspace(name);
      if (name !== workspaceName) setRenamingTaskId(null);
    },
    [seeWorkspace, workspaceName],
  );

  const toggleSidebar = useCallback(() => {
    // サイドバーの中か、閉じているあいだだけ上端にあるワークスペースのボタンにフォーカスがあれば、消える前に開閉のボタンへ移す
    const focused = document.activeElement;
    if (focused?.closest("nav") || (focused && focused === switcherRef.current)) toggleRef.current?.focus();
    setSwitcherOpen(false);
    setSidebarShown((v) => !v);
  }, []);

  // (以下の ⌘ は、Windows では Ctrl)
  // ⌘⇧S でサイドバーの開閉、⌘O でワークスペースのメニュー、⌘1〜⌘5 でツリーの順のワークスペースへ。入力欄にいても効く。
  // ダイアログやメニューを開いているあいだは、その上に別のものを重ねないよう何もしない。
  // ワークスペースのメニューだけは、行に出している ⌘1〜⌘5 と、閉じる ⌘O を受ける
  const dialogOpen =
    dialog !== null ||
    closingTask !== null ||
    archivingTask !== null ||
    closingWorkspace !== null ||
    renamingWorkspace !== null ||
    policyWorkspace !== null;
  const busy = dialogOpen || (openMenus > 0 && !switcherOpen);
  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isModShortcut(e, platform)) return;
      // 変換中のキーでは動かない(Safari は isComposing が偽で keyCode 229)
      if (e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        // メニューの戻り先のボタンが消えるので、メニューを開いたままサイドバーは開閉しない
        if (key !== "s" || openMenus > 0) return;
        toggleSidebar();
      } else if (key === "o") {
        // ワークスペースが無ければ、メニューを出すボタンも無い
        if (workspaceName !== null) setSwitcherOpen((v) => !v);
      } else {
        const target = /^\d$/.test(key) && Number(key) <= shortcutCount ? workspaces[Number(key) - 1] : undefined;
        if (!target) return;
        setSwitcherOpen(false);
        selectWorkspace(target.name);
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, openMenus, workspaces, workspaceName, selectWorkspace, toggleSidebar, platform]);

  // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、押したボタンに当てておく
  const openDialogFrom = (e: MouseEvent<HTMLButtonElement>, next: OpenDialog) => {
    e.currentTarget.focus();
    setDialog(next);
  };
  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

  const taskActions: TaskActions = {
    onRename: (t) => {
      // 名前を変える欄は会話の見出しに出るので、先にそのタスクを開く
      if (t.id !== task?.id) openTask(t);
      setRenamingTaskId(t.id);
    },
    onArchive: (t) => {
      // 動いているエージェントがいるときだけ、止まることを確かめる
      if (taskActivity(t) === "idle") archiveTask.mutate(t.id);
      else setArchivingTaskId(t.id);
    },
    onClose: (t) => setClosingTaskId(t.id),
  };

  // サイドバーが開いていればその中に、閉じていれば上端のボタンの列に置く
  let switcher: ReactNode = null;
  if (workspace) {
    const color = workspaceColors(workspaces.map((w) => w.name))[workspaces.indexOf(workspace)];
    const badge = <WorkspaceBadge name={workspace.title} colorIndex={color} />;
    const props = { ref: switcherRef, type: "button", title: `${workspace.title} ${keyLabel(platform, "O")}` } as const;
    switcher = (
      <WorkspaceMenu
        workspaces={workspaces}
        current={workspace}
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        onPick={selectWorkspace}
        onNew={() => setDialog("workspace")}
        onClose={setClosingWorkspaceName}
        onEditPolicy={setPolicyWorkspaceName}
        onOpenPolicy={(name) => openPolicy.mutate(name)}
        onToggleSpecReview={(name, on) => setSpecReview.mutate({ name, on })}
        onToggleSandbox={(name, on) => setSandbox.mutate({ name, on })}
        onRename={setRenamingWorkspaceName}
        trigger={
          sidebarShown ? (
            <button
              {...props}
              className={cx(
                "flex h-10 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover",
                focusRing,
              )}
            >
              {badge}
              <span className="sr-only">ワークスペース</span>{" "}
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{workspace.title}</span>
              <ChevronsUpDown aria-hidden="true" className="size-3.5 text-ink-sub" strokeWidth={2} />
            </button>
          ) : (
            <button {...props} style={noDrag} className={cx("ml-1 rounded-md", focusRing)}>
              {badge}
              <span className="sr-only">ワークスペース {workspace.title}</span>
            </button>
          )
        }
      />
    );
  }

  let body;
  if (tree.isPending) {
    body = (
      <Center>
        <Spinner />
      </Center>
    );
  } else if (tree.isError && !tree.data) {
    // 取り直しに失敗しただけなら、前のデータで会話を出したままにする
    body = (
      <Center>
        <ErrorState message={errorMessage(tree.error)} onRetry={() => void tree.refetch()} retrying={tree.isFetching} />
      </Center>
    );
  } else if (task && agent) {
    body = (
      <ConversationPane
        key={agent.id}
        agent={agent}
        task={task}
        drafts={drafts}
        composerRef={composerRef}
        focusRequestId={openTarget?.agentId === agent.id ? openTarget.requestId : null}
        onFocused={clearOpenTarget}
        dialogOpen={dialogOpen || openMenus > 0}
      />
    );
  } else {
    const icon = <ListPlus aria-hidden="true" className="size-6" strokeWidth={1.6} />;
    body = (
      <Center>
        {!workspace ? (
          <EmptyState
            icon={icon}
            title="ワークスペースを作成しましょう"
            description="ワークスペースの中に、リポジトリをまたぐタスクを並べます。"
            action={
              <Button variant="primary" onClick={(e) => openDialogFrom(e, "workspace")}>
                ワークスペースを作成
              </Button>
            }
          />
        ) : task ? (
          <EmptyState icon={icon} title="このタスクにはエージェントがいません" />
        ) : (
          <EmptyState
            icon={icon}
            title={`${workspace.title} で何を進めますか?`}
            description="タスクを作成すると、リポジトリごとにエージェントが動きます。左上の鉛筆のボタンから作成できます。"
          />
        )}
      </Center>
    );
  }

  // 上端のボタンの左端。信号ボタンの隣で、全画面と Windows では信号ボタンが無いので詰める
  const lead = fullscreen || platform === "windows" ? 14 : 88;
  // 全画面で macOS の帯が出ているあいだは、隠れる分だけ画面全体を下げる。
  // 帯を出したまま全画面を抜けると 0 が届かないことがあるので、全画面のときだけ使う
  const offset = fullscreen ? covered : 0;

  return (
    <PopoverCounter value={countMenus}>
      <div
        style={{ marginTop: offset, height: `calc(100% - ${offset}px)` }}
        className={cx("relative flex gap-1.5 bg-glass p-1.5", sidebarShown && "pl-0")}
      >
        {/* 上端のボタンは欄の外に重ね、欄を開閉しても開閉のボタンを動かさない。ボタンの間もつかめるようにする */}
        <div style={{ ...drag, left: lead }} className="absolute top-3.5 z-10 flex">
          <BarButton
            ref={toggleRef}
            icon={PanelLeft}
            label="サイドバー"
            hint={keyLabel(platform, "S", true)}
            pressed={sidebarShown}
            onClick={toggleSidebar}
          />
        </div>
        {/* 開いているときはサイドバーの右端、閉じているときは開閉のボタンの隣 */}
        <div
          style={{ ...drag, left: sidebarShown ? 192 : lead + 32 }}
          className="absolute top-3.5 z-10 flex items-center gap-1"
        >
          <WaitingMenu
            workspaces={workspaces}
            trigger={<BarButton icon={Inbox} label="対応待ち" badge={waitingMembers(workspaces).length} />}
            onPick={(t, a) => {
              openAgent(t, a);
              // いま開いている会話は開き直さないので、入力欄が自分でフォーカスを取らない
              if (a.id === agent?.id) composerRef.current?.focus();
            }}
          />
          <BarButton
            icon={SquarePen}
            label="新しいタスク"
            // ワークスペースがあるか分かるまでは、どちらのダイアログを出すか決められない
            disabled={!tree.data}
            onClick={(e) => openDialogFrom(e, workspace ? "task" : "workspace")}
          />
          {!sidebarShown && switcher}
        </div>

        {sidebarShown && (
          <Sidebar
            workspace={workspace}
            ready={!!tree.data}
            switcher={switcher}
            selectedTaskId={task?.id ?? null}
            selectedAgentId={agent?.id ?? null}
            doneTaskIds={doneTaskIds}
            onSelect={openAgent}
            onSettings={() => setDialog("settings")}
            onRestore={(t) => restoreTask.mutate(t.id)}
            {...taskActions}
          />
        )}
        {/* tabIndex は、ダイアログを開いた元のボタンが消えたときに、フォーカスを受け取るため(ui/useRestoreFocus) */}
        <main
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-pane bg-surface shadow-pane outline-none"
        >
          {/* 会話の見出しの帯。サイドバーを閉じているときは左の、右の欄を閉じているときは右の、重ねたボタンの場所を空ける */}
          <div
            style={{ ...drag, paddingLeft: sidebarShown ? 20 : lead + 136 }}
            className={cx("flex h-11 shrink-0 items-center border-b border-line", panelShown ? "pr-2" : "pr-11")}
          >
            {task && agent && (
              <ConversationHeader
                task={task}
                agent={agent}
                renaming={task.id === renamingTaskId}
                onRenameEnd={() => setRenamingTaskId(null)}
                composerRef={composerRef}
                {...taskActions}
              />
            )}
          </div>
          <WarningBanner />
          {body}
        </main>
        {panelShown && <SidePanel task={task} onOpen={(a) => openAgent(task, a)} />}
        {task && (
          <div className="absolute top-3.5 right-3.5 z-10 flex">
            <BarButton
              icon={PanelRight}
              label="右のパネル"
              pressed={panelShown}
              onClick={() => setPanelChoice(!panelShown)}
            />
          </div>
        )}

        {workspace && (
          <NewTaskDialog
            open={dialog === "task"}
            onOpenChange={closeDialog}
            workspace={workspace.name}
            workspaceTitle={workspace.title}
            onCreated={openTask}
          />
        )}
        <NewWorkspaceDialog open={dialog === "workspace"} onOpenChange={closeDialog} onCreated={selectWorkspace} />
        <RenameWorkspaceDialog
          workspace={renamingWorkspace}
          onOpenChange={(open) => {
            if (!open) setRenamingWorkspaceName(null);
          }}
        />
        <SettingsDialog open={dialog === "settings"} onOpenChange={closeDialog} />
        <PolicyDialog workspace={policyWorkspace} onClose={() => setPolicyWorkspaceName(null)} />
        <CloseWorkspaceSheet
          workspace={closingWorkspace}
          onOpenChange={(open) => {
            if (!open) setClosingWorkspaceName(null);
          }}
          onOpenTask={openTask}
          onClosed={(name) => {
            setClosingWorkspaceName(null);
            // 残りの先頭を見ていることにする。後で同じ名前で作ったものへ、勝手に移らない
            const next = workspaces.find((w) => w.name !== name);
            if (next) leaveWorkspace(name, next.name);
          }}
        />
        <ArchiveTaskDialog
          task={archivingTask}
          onOpenChange={(open) => {
            if (!open) setArchivingTaskId(null);
          }}
          onArchive={(t) => {
            setArchivingTaskId(null);
            archiveTask.mutate(t.id);
          }}
        />
        <CloseTaskDialog
          task={closingTask}
          onOpenChange={(open) => {
            if (!open) setClosingTaskId(null);
          }}
        />
      </div>
    </PopoverCounter>
  );
}

const Center = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>
);
