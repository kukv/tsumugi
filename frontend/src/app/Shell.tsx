import { Inbox, ListPlus, ListTodo, PanelLeft, PanelRight, Search, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { createDrafts } from "../features/conversation/drafts";
import { SidePanel } from "../features/conversation/SidePanel";
import { OpenedRemoteConversation, OpenedRemoteHeader } from "../features/remote/OpenedRemote";
import { createRemoteDrafts } from "../features/remote/remoteDrafts";
import { useRemoteRequest, useRemoteStatus } from "../features/remote/useRemote";
import { SettingsDialog, type SettingsPage } from "../features/settings/SettingsDialog";
import { useSettings } from "../features/settings/useSettings";
import type { AgentActions } from "../features/task/AgentMenu";
import type { TaskActions } from "../features/task/TaskMenu";
import { useTaskActions } from "../features/task/useTaskActions";
import type { SearchResult } from "../features/workspace/search";
import { SearchDialog } from "../features/workspace/SearchDialog";
import { type Jump, TaskList } from "../features/workspace/TaskList";
import { taskActivity } from "../features/workspace/taskStatus";
import { useWorkspaceActions } from "../features/workspace/useWorkspaceActions";
import { WaitingList } from "../features/workspace/WaitingList";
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
import { gap, rail } from "./layout";
import { keyLabel } from "./platform";
import { Rail, type RailItem, type RailView } from "./Rail";
import { ShellDialogs } from "./ShellDialogs";
import { useBlockFileDrop } from "./useBlockFileDrop";
import { useLayout } from "./useLayout";
import { type DialogTarget, useShellDialog } from "./useShellDialog";
import { useShortcuts } from "./useShortcuts";
import { useViewing } from "./useViewing";
import { WarningBanner } from "./WarningBanner";
import { useWindowFrame } from "./windowFrame";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

// 画面全体の枠。左から、機能の列、一覧、会話のカード、コンテキストの使用率と成果の欄。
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
  const navRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const moveFocusOut = useCallback((fit: { list: boolean; panel: boolean }) => {
    const focused = document.activeElement;
    if (!fit.list && navRef.current?.contains(focused)) toggleRef.current?.focus();
    if (!fit.panel && panelRef.current?.contains(focused)) panelToggleRef.current?.focus();
  }, []);
  const layout = useLayout(moveFocusOut);
  const { docked, shown, peek, closePeek } = layout;
  const [view, setView] = useState<RailView>("tasks");
  const [searching, setSearching] = useState(false);
  // 検索で選んだグループやアーカイブ済みの行
  const [jump, setJump] = useState<Jump | null>(null);
  // 検索で選んだものがあれば、閉じたあとのフォーカスの移し方。無ければ開く前の場所へ戻る
  const searchFocus = useRef<(() => void) | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [openMenus, setOpenMenus] = useState(0);
  const countMenus = useCallback((delta: number) => setOpenMenus((n) => n + delta), []);
  const switcherRef = useRef<HTMLButtonElement>(null);
  // 会話の入力欄
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [drafts] = useState(createDrafts);
  const [remoteDrafts] = useState(createRemoteDrafts);
  const hasPanel = !remoteTarget && task !== null;
  const panelShown = hasPanel && shown.panel;
  const { reveal } = viewing;
  // 一覧が出たら、ワークスペースのメニューは置き場所ごと消えるので、開いた印も戻す
  if (shown.list && switcherOpen) setSwitcherOpen(false);

  const toggleSidebar = () => {
    // 一覧の中か、閉じているあいだだけ上端にあるワークスペースのボタンにフォーカスがあれば、消える前に開閉のボタンへ移す
    const focused = document.activeElement;
    if (focused?.closest("nav") || (focused && focused === switcherRef.current)) toggleRef.current?.focus();
    setSwitcherOpen(false);
    layout.toggle("list");
  };
  const showList = (next: RailView) => {
    setView(next);
    layout.open("list");
  };
  const openSearch = () => {
    // メニューは閉じる。閉じたあとにフォーカスが戻るよう、開く前にメニューを出すボタンへ移す
    if (switcherOpen) switcherRef.current?.focus();
    setSwitcherOpen(false);
    searchFocus.current = null;
    setSearching(true);
  };

  // ⌘1〜⌘5 と切り替えのメニュー。たたんであれば開いて、行が見える所まで送る
  const pickWorkspace = useCallback(
    (name: string) => {
      setSwitcherOpen(false);
      selectWorkspace(name);
      reveal();
    },
    [selectWorkspace, reveal],
  );
  // ⌘1〜⌘5 は会話を見る操作なので、重ねた一覧は閉じる
  const jumpToWorkspace = useCallback(
    (name: string) => {
      if (peek === "list") {
        if (navRef.current?.contains(document.activeElement)) toggleRef.current?.focus();
        closePeek();
      }
      pickWorkspace(name);
    },
    [peek, closePeek, pickWorkspace],
  );
  // 許可を求めるポップアップ(App が出す)の間は、ダイアログを開いているのと同じに扱う
  const requested = useRemoteRequest() !== null;
  const dialogOpen = settingsPage !== null || dialog !== null || searching || requested;
  useShortcuts({
    busy: dialogOpen || (openMenus > 0 && !switcherOpen),
    menuOpen: openMenus > 0,
    workspaces,
    onToggleSidebar: toggleSidebar,
    onSearch: openSearch,
    onPickWorkspace: jumpToWorkspace,
  });

  const focusConversation = () => {
    const input = composerRef.current ?? document.querySelector<HTMLElement>("main textarea");
    (input ?? document.querySelector<HTMLElement>("main"))?.focus();
  };
  // 検索で選んだもの。会話のあるものは会話を開き、無いものは一覧の行まで送る
  const openResult = (result: SearchResult) => {
    searchFocus.current = focusConversation;
    if (result.kind === "task") {
      closePeek();
      viewing.openTask(result.task);
      reveal();
    } else if (result.kind === "remote") {
      closePeek();
      const { peerId, peerName, taskId, agentId } = result;
      viewing.openRemote({ peerId, peerName, taskId, agentId });
    } else if (result.kind === "workspace") {
      jumpToWorkspace(result.workspace);
    } else {
      // 行へのフォーカスは一覧が移す
      searchFocus.current = () => {};
      showList("tasks");
      const row = result.kind === "group" ? `group:${result.groupId}` : `archived:${result.taskId}`;
      setJump({ workspace: result.workspace, row, archived: result.kind === "archived" });
    }
  };

  // 重ねて出した列は、外を押すと閉じる。列から開いたメニューとダイアログの中は、外に数えない
  useEffect(() => {
    if (!peek || dialogOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-peek], [role="dialog"], [role="menu"]')) return;
      closePeek();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [peek, dialogOpen, closePeek]);

  // 接続の状態は、設定がオンのときだけ問い合わせる
  const remoteStatus = useRemoteStatus({ enabled: remote });
  const connected = remoteStatus.data?.peers.filter((peer) => peer.connected).length ?? 0;

  // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、押したボタンに当てておく
  const openDialogFrom = (e: MouseEvent<HTMLButtonElement>, target: DialogTarget) => {
    e.currentTarget.focus();
    openDialog(target);
  };

  const taskActions: TaskActions = {
    onRename: (t) => {
      // 重ねた一覧は、見出しの名前の欄を隠す
      closePeek();
      viewing.startRename(t);
    },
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
            description="タスクを作成すると、リポジトリごとにエージェントが動きます。一覧の上のボタンから作成できます。"
          />
        )}
      </Center>
    );
  }

  // 信号ボタンがあるか。全画面と Windows には無いので詰める
  const trafficLights = !fullscreen && platform !== "windows";
  // 一覧の左端(機能の列と間)
  const listLeft = rail + gap;
  // 上端の開閉のボタンの左端。一覧を開閉しても動かさない
  const lead = listLeft + 8;
  // 全画面で macOS の帯が出ているあいだは、隠れる分だけ画面全体を下げる。
  // 帯を出したまま全画面を抜けると 0 が届かないことがあるので、全画面のときだけ使う
  const offset = fullscreen ? covered : 0;

  const railItems: RailItem[] = [
    { view: "tasks", label: "タスク", icon: ListTodo },
    { view: "waiting", label: "対応待ち", icon: Inbox, badge: waitingMembers(workspaces).length },
  ];

  return (
    <PopoverCounter value={countMenus}>
      <div
        style={{ marginTop: offset, height: `calc(100% - ${offset}px)` }}
        className="relative flex gap-1.5 bg-glass p-1.5 pl-0"
      >
        <Rail
          items={railItems}
          current={view}
          lowered={trafficLights}
          onSelect={showList}
          onSettings={() => setSettingsPage({ kind: "general" })}
          remote={remote ? { connected, onOpen: () => openDialog({ kind: "remote" }) } : undefined}
        />
        {/* 上端のボタンは欄の外に重ね、一覧を開閉しても開閉のボタンを動かさない。ボタンの間もつかめるようにする */}
        <div data-peek style={{ ...drag, left: lead }} className="absolute top-3.5 z-[35] flex">
          <BarButton
            ref={toggleRef}
            icon={PanelLeft}
            label="サイドバー"
            hint={keyLabel(platform, "S", true)}
            pressed={shown.list}
            onClick={toggleSidebar}
          />
        </div>
        {/* 一覧を出しているときは一覧の右端、閉じているときは開閉のボタンの隣 */}
        <div
          data-peek
          style={{ ...drag, left: shown.list ? listLeft + 232 : lead + 32 }}
          className="absolute top-3.5 z-[35] flex items-center gap-1"
        >
          <BarButton
            icon={Search}
            label="検索"
            hint={keyLabel(platform, "O")}
            onClick={(e) => {
              // macOS の WebKit は押してもフォーカスを当てない。閉じたときに戻れるよう、自分で当てる
              e.currentTarget.focus();
              openSearch();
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
                workspace
                  ? {
                      kind: "newTask",
                      workspace: workspace.name,
                      groupId: task?.workspace === workspace.name ? task.groupId : "",
                    }
                  : { kind: "newWorkspace" },
              )
            }
          />
          {!shown.list && workspace && (
            <WorkspaceSwitcher
              workspaces={workspaces}
              current={workspace}
              open={switcherOpen}
              onOpenChange={setSwitcherOpen}
              onPick={pickWorkspace}
              buttonRef={switcherRef}
            />
          )}
        </div>

        {/* 閉じていても外さず、開閉を保つ */}
        <nav
          ref={navRef}
          aria-label="ワークスペースとタスク"
          hidden={!shown.list}
          data-peek={peek === "list" || undefined}
          className={cx(
            "flex w-[300px] shrink-0 flex-col",
            peek === "list"
              ? "absolute top-1.5 bottom-1.5 left-[90px] z-30 rounded-pane border border-line bg-surface shadow-overlay"
              : // 右の縦の線は、枠の余白の分だけ伸ばして上下の端まで引く
                "-my-1.5 border-r border-line py-1.5",
          )}
        >
          <TaskList
            workspaces={workspaces}
            ready={!!tree.data}
            currentWorkspace={workspace?.name ?? null}
            // 選んだ印は、手元と相手の両方には付けない
            selectedTaskId={remoteTarget ? null : (task?.id ?? null)}
            selectedAgentId={remoteTarget ? null : (agent?.id ?? null)}
            selectedRemote={remoteTarget}
            onSelectRemote={(target) => {
              closePeek();
              viewing.openRemote(target);
            }}
            remote={remote}
            jump={jump}
            revealSeq={viewing.revealSeq}
            visible={shown.list}
            headerStart={lead + 32 - listLeft}
            waiting={
              view === "waiting" ? (
                <WaitingList
                  workspaces={workspaces}
                  onPick={(t, a) => {
                    closePeek();
                    openAgent(t, a);
                    reveal();
                    // いま開いている会話は開き直さないので、入力欄が自分でフォーカスを取らない
                    if (a.id === agent?.id) composerRef.current?.focus();
                  }}
                />
              ) : undefined
            }
            doneTaskIds={viewing.doneTaskIds}
            onSelect={(t, a) => {
              // いま開いている会話は開き直さないので、重ねた一覧を閉じるときに入力欄へ移す
              if (peek === "list" && a?.id === agent?.id) composerRef.current?.focus();
              closePeek();
              openAgent(t, a);
            }}
            onPickWorkspace={(name) => {
              if (peek === "list" && name === workspace?.name) composerRef.current?.focus();
              closePeek();
              selectWorkspace(name);
            }}
            onNewTask={(name, groupId) => openDialog({ kind: "newTask", workspace: name, groupId })}
            onNewWorkspace={() => openDialog({ kind: "newWorkspace" })}
            onRestore={(t) => restore.mutate(t.id)}
            onOpenDialog={openDialog}
            onOpenSettings={(name) => setSettingsPage({ kind: "workspace", name })}
            {...taskActions}
            {...agentActions}
          />
        </nav>
        {/* tabIndex は、ダイアログを開いた元のボタンが消えたときに、フォーカスを受け取るため(ui/useRestoreFocus) */}
        <main
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-pane bg-surface shadow-pane outline-none"
        >
          {/* 会話の見出しの帯。一覧を閉じているときは、左の重ねたボタンの場所を空ける */}
          <div
            style={{ ...drag, paddingLeft: docked.list ? 20 : lead + 132 - listLeft }}
            className="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-2"
          >
            <div className="flex min-w-0 flex-1 items-center">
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
            {hasPanel && (
              <div data-peek className="flex">
                <BarButton
                  ref={panelToggleRef}
                  icon={PanelRight}
                  label="右のパネル"
                  pressed={panelShown}
                  onClick={() => layout.toggle("panel")}
                />
              </div>
            )}
          </div>
          <WarningBanner />
          {body}
        </main>
        {panelShown && (
          <div
            ref={panelRef}
            data-peek={peek === "panel" || undefined}
            // 重ねるときは見出しの下から出し、開閉のボタンを隠さない
            className={cx("flex", peek === "panel" && "absolute top-[50px] right-1.5 bottom-1.5 z-30 shadow-overlay")}
          >
            <SidePanel
              task={task}
              agent={agent}
              onOpen={(a) => {
                if (peek === "panel") closePeek();
                openAgent(task, a);
              }}
            />
          </div>
        )}

        {searching && (
          <SearchDialog
            workspaces={workspaces}
            remote={remote}
            onClose={() => setSearching(false)}
            onPick={openResult}
            onCloseAutoFocus={(e) => {
              if (!searchFocus.current) return;
              e.preventDefault();
              searchFocus.current();
            }}
          />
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
          onTaskCreated={(t) => {
            closePeek();
            openTask(t);
            reveal();
          }}
          onOpenTask={(t) => {
            setSettingsPage(null);
            openTask(t);
            reveal();
          }}
          onArchiveTask={(t) => archive.mutate(t.id)}
          onCloseAgent={(a) => closeAgent.mutate(a.id)}
          onWorkspaceCreated={pickWorkspace}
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
