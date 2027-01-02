import { ArrowLeft, Inbox, ListPlus, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { createDrafts } from "../features/conversation/drafts";
import { SidePanel } from "../features/conversation/SidePanel";
import { OpenedRemoteConversation, OpenedRemoteHeader } from "../features/remote/OpenedRemote";
import { createRemoteDrafts } from "../features/remote/remoteDrafts";
import { useRemoteRequest } from "../features/remote/useRemote";
import { DiscardDialog } from "../features/settings/DiscardDialog";
import { type SettingsPage, SettingsView } from "../features/settings/SettingsView";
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
import { drag, noDrag } from "../ui/drag";
import { EmptyState } from "../ui/EmptyState";
import { ErrorState } from "../ui/ErrorState";
import { isComposing } from "../ui/keys";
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
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingExit, setPendingExit] = useState<{ after?: () => void } | null>(null);
  const settingsShown = settingsPage !== null;

  const closeSettings = (after?: () => void) => {
    setPendingExit(null);
    setSettingsDirty(false);
    setSettingsPage(null);
    after?.();
  };
  const leaveSettings = (after?: () => void) => {
    if (settingsDirty) {
      setPendingExit({ after });
    } else {
      closeSettings(after);
    }
  };

  const viewing = useViewing(settingsShown, leaveSettings);
  const { tree, workspaces, workspace, task, agent, openAgent, openTask, selectWorkspace, remoteTarget } = viewing;
  // 読み込み中と読めないときは、オフと同じに扱う
  const remote = useSettings().data?.remote ?? false;
  const { dialog, openDialog, closeDialog } = useShellDialog(workspaces, workspace, remote);
  const { openPolicy } = useWorkspaceActions();
  const { archive, restore, closeAgent, reopenAgent } = useTaskActions();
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
  const settingsMain = useRef<HTMLElement>(null);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const conversationMain = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (settingsShown) {
      settingsMain.current?.focus();
    } else if (settingsTrigger.current) {
      const trigger = settingsTrigger.current;
      settingsTrigger.current = null;
      (trigger.isConnected ? trigger : conversationMain.current)?.focus();
    }
  }, [settingsShown]);

  const openSettings = (page: SettingsPage, trigger: HTMLElement | null) => {
    settingsTrigger.current = trigger ?? conversationMain.current;
    setSettingsPage(page);
  };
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
  const dialogOpen = dialog !== null || requested;
  useShortcuts({
    busy: settingsShown || dialogOpen || (openMenus > 0 && !switcherOpen),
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
      onOpenSettings={(name) => openSettings({ kind: "workspace", name }, switcherRef.current)}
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
        dialogOpen={settingsShown || dialogOpen || openMenus > 0}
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
  const frameStyle = { marginTop: offset, height: `calc(100% - ${offset}px)` };

  return (
    <PopoverCounter value={countMenus}>
      {settingsPage && (
        <div style={frameStyle} className="flex bg-glass p-1.5">
          <main
            ref={settingsMain}
            tabIndex={-1}
            className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-pane bg-surface shadow-pane outline-none"
            onKeyDown={(e) => {
              if (
                e.key !== "Escape" ||
                e.defaultPrevented ||
                dialogOpen ||
                openMenus > 0 ||
                pendingExit ||
                !e.currentTarget.contains(e.target as Node) ||
                isComposing(e.nativeEvent)
              )
                return;
              leaveSettings();
            }}
          >
            <div
              style={{ ...drag, paddingLeft: lead }}
              className="flex h-11 shrink-0 items-center gap-3 border-b border-line pr-3"
            >
              <Button
                size="sm"
                variant="ghost"
                style={noDrag}
                onClick={(e) => {
                  e.currentTarget.focus();
                  leaveSettings();
                }}
              >
                <ArrowLeft aria-hidden="true" className="size-3.5" />
                戻る
              </Button>
              <h1 className="m-0 text-ui font-semibold">設定</h1>
            </div>
            <WarningBanner />
            <SettingsView
              page={settingsPage}
              onPage={setSettingsPage}
              workspaces={workspaces}
              onDirtyChange={setSettingsDirty}
              onOpenDialog={openDialog}
              onOpenPolicy={(name) => openPolicy.mutate(name)}
            />
          </main>
        </div>
      )}
      {/* 設定から戻ったとき、発言の編集とスクロール位置が残るようにする */}
      <div
        hidden={settingsShown}
        style={frameStyle}
        className={cx("relative gap-1.5 bg-glass p-1.5", settingsShown ? "hidden" : "flex", sidebarShown && "pl-0")}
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
            onClick={(e) => openDialogFrom(e, { kind: workspace ? "newTask" : "newWorkspace" })}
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
            onSettings={() =>
              openSettings(
                { kind: "general" },
                document.activeElement instanceof HTMLElement ? document.activeElement : null,
              )
            }
            onRemote={remote ? () => openDialog({ kind: "remote" }) : undefined}
            onRestore={(t) => restore.mutate(t.id)}
            {...taskActions}
            {...agentActions}
          />
        )}
        {/* tabIndex は、ダイアログを開いた元のボタンが消えたときに、フォーカスを受け取るため(ui/useRestoreFocus) */}
        <main
          ref={conversationMain}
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
          {!settingsShown && <WarningBanner />}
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
      </div>
      {pendingExit && (
        <DiscardDialog onCancel={() => setPendingExit(null)} onDiscard={() => closeSettings(pendingExit.after)} />
      )}

      <ShellDialogs
        dialog={dialog}
        onClose={closeDialog}
        onOpenTask={(t) => {
          if (settingsShown) leaveSettings(() => openTask(t));
          else openTask(t);
        }}
        onArchiveTask={(t) => archive.mutate(t.id)}
        onCloseAgent={(a) => closeAgent.mutate(a.id)}
        onWorkspaceCreated={selectWorkspace}
        onWorkspaceClosed={(name) => {
          viewing.leaveClosedWorkspace(name);
          setSettingsPage((page) => (page?.kind === "workspace" && page.name === name ? { kind: "general" } : page));
        }}
      />
    </PopoverCounter>
  );
}

const Center = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>
);
