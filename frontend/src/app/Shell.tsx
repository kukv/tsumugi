import { Inbox, ListPlus, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { createDrafts } from "../features/conversation/drafts";
import { SidePanel } from "../features/conversation/SidePanel";
import { OpenedRemoteConversation, OpenedRemoteHeader } from "../features/remote/OpenedRemote";
import { createRemoteDrafts } from "../features/remote/remoteDrafts";
import { useRemoteRequest } from "../features/remote/useRemote";
import { SettingsDialog, type SettingsPage } from "../features/settings/SettingsDialog";
import { useSettings } from "../features/settings/useSettings";
import type { AgentActions } from "../features/task/AgentMenu";
import type { TaskActions } from "../features/task/TaskMenu";
import { useTaskActions } from "../features/task/useTaskActions";
import { Sidebar } from "../features/workspace/Sidebar";
import { taskActivity } from "../features/workspace/taskStatus";
import { useWorkspaceActions } from "../features/workspace/useWorkspaceActions";
import { WaitingMenu } from "../features/workspace/WaitingMenu";
import { waitingMembers } from "../features/workspace/workspaceOrder";
import { BarButton } from "../ui/BarButton";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { drag } from "../ui/drag";
import { EmptyState } from "../ui/EmptyState";
import { ErrorState } from "../ui/ErrorState";
import { PopoverCounter } from "../ui/Popover";
import { Spinner } from "../ui/Spinner";
import { useApp } from "./AppProviders";
import { keyLabel } from "./platform";
import { ShellDialogs } from "./ShellDialogs";
import { useBlockFileDrop } from "./useBlockFileDrop";
import { type DialogTarget, useShellDialog } from "./useShellDialog";
import { useShortcuts } from "./useShortcuts";
import { useViewing } from "./useViewing";
import { WarningBanner } from "./WarningBanner";
import { useWindowFrame } from "./windowFrame";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

// 画面全体の枠。左にサイドバー、中央に会話のカード、右にコンテキストの使用率と成果の欄。
// 何を出すかは useViewing、開いているダイアログは useShellDialog が決める
export function Shell() {
  const { platform } = useApp();
  const viewing = useViewing();
  const { tree, workspaces, workspace, task, agent, openAgent, openTask, selectWorkspace, remoteTarget } = viewing;
  // 読み込み中と読めないときは、オフと同じに扱う
  const remote = useSettings().data?.remote ?? false;
  const { dialog, openDialog, closeDialog } = useShellDialog(workspaces, remote);
  // 設定で開いているページ。閉じていれば null。中から開くダイアログは dialog が持ち、手前に重なる
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null);
  const { openPolicy } = useWorkspaceActions();
  const { archive, restore, closeAgent, reopenAgent, move } = useTaskActions();
  const { fullscreen, covered } = useWindowFrame();
  useBlockFileDrop();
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
  const [remoteDrafts] = useState(createRemoteDrafts);
  const panelShown = !remoteTarget && task !== null && (panelChoice ?? true);

  const toggleSidebar = useCallback(() => {
    // サイドバーの中か、閉じているあいだだけ上端にあるワークスペースのボタンにフォーカスがあれば、消える前に開閉のボタンへ移す
    const focused = document.activeElement;
    if (focused?.closest("nav") || (focused && focused === switcherRef.current)) toggleRef.current?.focus();
    setSwitcherOpen(false);
    setSidebarShown((v) => !v);
  }, []);

  const toggleSwitcher = useCallback(() => setSwitcherOpen((v) => !v), []);
  const pickWorkspace = useCallback(
    (name: string) => {
      setSwitcherOpen(false);
      selectWorkspace(name);
    },
    [selectWorkspace],
  );
  // 許可を求めるポップアップ(App が出す)の間は、ダイアログを開いているのと同じに扱う
  const requested = useRemoteRequest() !== null;
  const dialogOpen = settingsPage !== null || dialog !== null || requested;
  useShortcuts({
    busy: dialogOpen || (openMenus > 0 && !switcherOpen),
    menuOpen: openMenus > 0,
    workspaces,
    onToggleSidebar: toggleSidebar,
    onToggleSwitcher: toggleSwitcher,
    onPickWorkspace: pickWorkspace,
  });

  // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、押したボタンに当てておく
  const openDialogFrom = (e: MouseEvent<HTMLButtonElement>, target: DialogTarget) => {
    e.currentTarget.focus();
    openDialog(target);
  };

  const taskActions: TaskActions = {
    onRename: viewing.startRename,
    onArchive: (t) => {
      // 動いているエージェントがいるときだけ、止まることを確かめる
      if (taskActivity(t) === "idle") archive.mutate(t.id);
      else openDialog({ kind: "archiveTask", taskId: t.id });
    },
    onClose: (t) => openDialog({ kind: "closeTask", taskId: t.id }),
    onMove: (t, groupId) => move.mutate({ taskId: t.id, groupId }),
    onNewGroup: (t) => openDialog({ kind: "newGroup", workspace: t.workspace, taskId: t.id }),
    groupsOf: (name) => workspaces.find((w) => w.name === name)?.groups ?? [],
  };

  const agentActions: AgentActions = {
    onCloseAgent: (a) => {
      // 動いているときだけ、止まることを確かめる
      if (a.status === "idle" || a.status === "stopped") closeAgent.mutate(a.id);
      else openDialog({ kind: "closeAgent", agentId: a.id });
    },
    onReopenAgent: (a) => reopenAgent.mutate(a.id),
    onDeleteAgents: (agents) => openDialog({ kind: "deleteAgents", agentIds: agents.map((a) => a.id) }),
  };

  // サイドバーが開いていればその中に、閉じていれば上端のボタンの列に置く
  const switcher = workspace && (
    <WorkspaceSwitcher
      workspaces={workspaces}
      current={workspace}
      compact={!sidebarShown}
      open={switcherOpen}
      onOpenChange={setSwitcherOpen}
      onPick={selectWorkspace}
      onOpenDialog={openDialog}
      onOpenSettings={(name) => setSettingsPage({ kind: "workspace", name })}
      buttonRef={switcherRef}
    />
  );

  let body;
  if (remoteTarget) {
    // 手元のツリーの状態によらず出す
    body = <OpenedRemoteConversation target={remoteTarget} drafts={remoteDrafts} onLeave={viewing.leaveRemote} />;
  } else if (tree.isPending) {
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
        focusRequestId={viewing.focusRequestId}
        onFocused={viewing.clearOpenTarget}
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
              <Button variant="primary" onClick={(e) => openDialogFrom(e, { kind: "newWorkspace" })}>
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
            onClick={(e) =>
              openDialogFrom(
                e,
                workspace ? { kind: "newTask", workspace: workspace.name, groupId: "" } : { kind: "newWorkspace" },
              )
            }
          />
          {!sidebarShown && switcher}
        </div>

        {sidebarShown && (
          <Sidebar
            workspace={workspace}
            ready={!!tree.data}
            switcher={switcher}
            // 選んだ印は、手元と相手の両方には付けない
            selectedTaskId={remoteTarget ? null : (task?.id ?? null)}
            selectedAgentId={remoteTarget ? null : (agent?.id ?? null)}
            selectedRemote={remoteTarget}
            onSelectRemote={viewing.openRemote}
            doneTaskIds={viewing.doneTaskIds}
            onSelect={openAgent}
            onSettings={() => setSettingsPage({ kind: "general" })}
            onRemote={remote ? () => openDialog({ kind: "remote" }) : undefined}
            onRestore={(t) => restore.mutate(t.id)}
            {...taskActions}
            {...agentActions}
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
            {remoteTarget ? (
              <OpenedRemoteHeader target={remoteTarget} />
            ) : (
              task &&
              agent && (
                <ConversationHeader
                  task={task}
                  agent={agent}
                  renaming={task.id === viewing.renamingTaskId}
                  onRenameEnd={viewing.endRename}
                  composerRef={composerRef}
                  {...taskActions}
                />
              )
            )}
          </div>
          <WarningBanner />
          {body}
        </main>
        {panelShown && <SidePanel task={task} agent={agent} onOpen={(a) => openAgent(task, a)} />}
        {task && !remoteTarget && (
          <div className="absolute top-3.5 right-3.5 z-10 flex">
            <BarButton
              icon={PanelRight}
              label="右のパネル"
              pressed={panelShown}
              onClick={() => setPanelChoice(!panelShown)}
            />
          </div>
        )}

        {settingsPage && (
          <SettingsDialog
            page={settingsPage}
            onPage={setSettingsPage}
            workspaces={workspaces}
            onClose={() => setSettingsPage(null)}
            onOpenDialog={openDialog}
            onOpenPolicy={(name) => openPolicy.mutate(name)}
          />
        )}
        <ShellDialogs
          dialog={dialog}
          onClose={closeDialog}
          onTaskCreated={openTask}
          onOpenTask={(t) => {
            setSettingsPage(null);
            openTask(t);
          }}
          onArchiveTask={(t) => archive.mutate(t.id)}
          onCloseAgent={(a) => closeAgent.mutate(a.id)}
          onWorkspaceCreated={selectWorkspace}
          onMoveTask={(taskId, groupId) => move.mutate({ taskId, groupId })}
          onWorkspaceClosed={(name) => {
            viewing.leaveClosedWorkspace(name);
            setSettingsPage((page) => (page?.kind === "workspace" && page.name === name ? { kind: "general" } : page));
          }}
        />
      </div>
    </PopoverCounter>
  );
}

const Center = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>
);
