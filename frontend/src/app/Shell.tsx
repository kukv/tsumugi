import { Inbox, ListPlus, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { ConversationHeader } from "../features/conversation/ConversationHeader";
import { ConversationPane } from "../features/conversation/ConversationPane";
import { createDraftsByMachine } from "../features/conversation/drafts";
import { SidePanel } from "../features/conversation/SidePanel";
import type { AgentActions } from "../features/task/AgentMenu";
import type { TaskActions } from "../features/task/TaskMenu";
import { useTaskActions } from "../features/task/useTaskActions";
import { Sidebar } from "../features/workspace/Sidebar";
import { taskActivity } from "../features/workspace/taskStatus";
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
import { MachineScope, useApp } from "./AppProviders";
import { ConnectionBanner, ConnectionMessage } from "./ConnectionStatus";
import { isLocal } from "./machines";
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
// 何を出すかは useViewing、開いているダイアログは useShellDialog が決める。中の部品は、見ている PC を触る
export function Shell() {
  const viewing = useViewing();
  return (
    <MachineScope machine={viewing.machine}>
      <Frame viewing={viewing} />
    </MachineScope>
  );
}

function Frame({ viewing }: { viewing: ReturnType<typeof useViewing> }) {
  const { platform, machine, online } = useApp();
  const { trees, tree, workspace, task, agent, openAgent, openTask, selectWorkspace } = viewing;
  const { dialog, dialogMachine, openDialog, closeDialog } = useShellDialog(trees, machine, workspace);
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
  // 会話の入力欄
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [draftsOf] = useState(createDraftsByMachine);
  const panelShown = task !== null && (panelChoice ?? true);

  const toggleSidebar = useCallback(() => {
    // サイドバーの中か、閉じているあいだだけ上端にあるワークスペースのボタンにフォーカスがあれば、消える前に開閉のボタンへ移す
    const focused = document.activeElement;
    if (focused?.closest("nav") || (focused && focused === switcherRef.current)) toggleRef.current?.focus();
    setSwitcherOpen(false);
    setSidebarShown((v) => !v);
  }, []);

  const toggleSwitcher = useCallback(() => setSwitcherOpen((v) => !v), []);
  const pickWorkspace = useCallback(
    (machineId: string, name: string) => {
      setSwitcherOpen(false);
      selectWorkspace(machineId, name);
    },
    [selectWorkspace],
  );
  const dialogOpen = dialog !== null;
  // ほかの PC があれば、見ている PC にワークスペースが無くても、移れるようにする
  const hasSwitcher = workspace !== null || trees.length > 1;
  useShortcuts({
    busy: dialogOpen || (openMenus > 0 && !switcherOpen),
    menuOpen: openMenus > 0,
    machines: trees,
    hasSwitcher,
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
  };

  // サイドバーが開いていればその中に、閉じていれば上端のボタンの列に置く
  const switcher = hasSwitcher && (
    <WorkspaceSwitcher
      machines={trees}
      current={workspace}
      compact={!sidebarShown}
      open={switcherOpen}
      onOpenChange={setSwitcherOpen}
      onPick={selectWorkspace}
      onOpenDialog={openDialog}
      buttonRef={switcherRef}
    />
  );

  let body;
  if (!online && !tree?.data) {
    // どの PC を見ていたか確かめているあいだは、名前もまだ分からない
    body = (
      <Center>
        {machine.name === "" ? <Spinner /> : <ConnectionMessage machine={machine} local={trees[0].machine} />}
      </Center>
    );
  } else if (!tree || tree.isPending) {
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
        key={`${machine.id}/${agent.id}`}
        agent={agent}
        task={task}
        drafts={draftsOf(machine.id)}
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
            machines={trees}
            trigger={<BarButton icon={Inbox} label="対応待ち" badge={waitingMembers(trees).length} />}
            onPick={(machineId, t, a) => {
              openAgent(machineId, t, a);
              // いま開いている会話は開き直さないので、入力欄が自分でフォーカスを取らない
              if (machineId === machine.id && a.id === agent?.id) composerRef.current?.focus();
            }}
          />
          <BarButton
            icon={SquarePen}
            label="新しいタスク"
            // ワークスペースがあるか分かるまでは、どちらのダイアログを出すか決められない
            disabled={!tree?.data || (workspace !== null && !online)}
            onClick={(e) => openDialogFrom(e, { kind: workspace ? "newTask" : "newWorkspace" })}
          />
          {!sidebarShown && switcher}
        </div>

        {sidebarShown && (
          <Sidebar
            workspace={workspace}
            ready={!!tree?.data}
            switcher={switcher}
            selectedTaskId={task?.id ?? null}
            selectedAgentId={agent?.id ?? null}
            doneTaskIds={viewing.doneTaskIds}
            onSelect={(t, a) => openAgent(machine.id, t, a)}
            onSettings={() => openDialog({ kind: "settings" })}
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
            {task && agent && (
              <ConversationHeader
                task={task}
                agent={agent}
                renaming={task.id === viewing.renamingTaskId}
                onRenameEnd={viewing.endRename}
                composerRef={composerRef}
                {...taskActions}
              />
            )}
          </div>
          <WarningBanner />
          {!isLocal(machine) && tree?.data && <ConnectionBanner machine={machine} local={trees[0].machine} />}
          {body}
        </main>
        {panelShown && <SidePanel key={machine.id} task={task} onOpen={(a) => openAgent(machine.id, task, a)} />}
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

        <ShellDialogs
          dialog={dialog}
          machine={dialogMachine}
          machines={trees.map((t) => t.machine)}
          onClose={closeDialog}
          onOpenTask={openTask}
          onWorkspaceCreated={selectWorkspace}
          onWorkspaceClosed={viewing.leaveClosedWorkspace}
        />
      </div>
    </PopoverCounter>
  );
}

const Center = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>
);
