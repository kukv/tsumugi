import { FolderTree, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConversationHeader, ConversationPane } from "../features/conversation/ConversationPane";
import { SettingsDialog } from "../features/settings/SettingsDialog";
import { CloseTaskDialog } from "../features/task/CloseTaskDialog";
import { NewTaskDialog } from "../features/task/NewTaskDialog";
import { PromoteTaskDialog } from "../features/task/PromoteTaskDialog";
import { NewWorkspaceDialog } from "../features/workspace/NewWorkspaceDialog";
import { useTree } from "../features/workspace/useTree";
import { WorkspaceTree } from "../features/workspace/WorkspaceTree";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { useApp } from "./AppProviders";
import { TitleBar } from "./TitleBar";
import { useAgentEvents } from "./useAgentEvents";
import { WarningBanner } from "./WarningBanner";

// 選んでいるタスクとエージェント。中身はツリーのクエリから毎回引く(状態の変化を取りこぼさない)
type Selection = { taskId: string; agentId: string | null };
type OpenDialog = "task" | "workspace" | "settings" | null;

// 画面全体の枠。上端に帯、その下の左にメニュー列とツリー、中央に選んだ会話。何を出すかはここの state で決める
export function Shell() {
  const { api } = useApp();
  const tree = useTree();
  const [selection, setSelection] = useState<Selection | null>(null);
  // 通知から開いた会話で、そこまで送る確認。送り終えるか、自分で会話を選んだら捨てる
  const [openTarget, setOpenTarget] = useState<{ agentId: string; requestId: string } | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [closingTaskId, setClosingTaskId] = useState<string | null>(null);
  const [promotingTaskId, setPromotingTaskId] = useState<string | null>(null);
  const [treeShown, setTreeShown] = useState(true);
  // 昇格したあと、入力欄にフォーカスを置くエージェント(オーケストレーター)。押した「＋」は消えて戻す先が無いため
  const focusComposerOf = useRef<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);

  // 通知が押されたら、その会話に切り替える。開いているダイアログは入力中かもしれないので閉じない
  useAgentEvents(({ taskId, agentId, requestId }) => {
    setSelection({ taskId, agentId });
    setOpenTarget({ agentId, requestId });
  });

  // 利用者の操作で会話を切り替える。通知の確認が出ないままでも、後でフォーカスを奪わないようにする
  const select = (next: Selection) => {
    setSelection(next);
    setOpenTarget(null);
  };

  const tasks = (tree.data ?? []).flatMap((w) => w.tasks);
  const task = tasks.find((t) => t.id === selection?.taskId) ?? null;
  const agent = task?.agents.find((a) => a.id === selection?.agentId) ?? null;
  const closingTask = tasks.find((t) => t.id === closingTaskId) ?? null;
  // 昇格の途中でツリーを取り直すとソロでなくなるが、終わるまでダイアログは出したままにする
  const promotingTask = tasks.find((t) => t.id === promotingTaskId) ?? null;

  // 下で出すダイアログのどれかを開いているか。ダイアログを足したらここにも足す
  const dialogOpen = dialog !== null || closingTask !== null || promotingTask !== null;

  // 出している会話を Go に伝える。失敗や、続けて呼んだときの順の入れ替わりは、通知が 1 つ余分に出るか
  // 出ないだけなので、画面には出さない
  const viewingAgentId = agent?.id ?? "";
  useEffect(() => {
    api.setViewing(viewingAgentId).catch(() => {});
  }, [api, viewingAgentId]);

  // そのエージェントの会話が出たら、入力欄へ移す。会話の部品は入力欄を 1 つだけ持つ
  useEffect(() => {
    if (agent === null || focusComposerOf.current !== agent.id) return;
    focusComposerOf.current = null;
    mainRef.current?.querySelector("textarea")?.focus();
  }, [agent]);

  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

  return (
    <div className="flex h-full flex-col bg-ground">
      <TitleBar treeShown={treeShown}>
        {task && agent && (
          <ConversationHeader task={task} agent={agent} onCloseTask={() => setClosingTaskId(task.id)} />
        )}
      </TitleBar>
      <div className="flex min-h-0 flex-1">
        {/* 機能ごとのボタンの列。上に左の欄を開閉するボタン(機能が増えたらここに足す)、下に設定 */}
        <nav aria-label="メニュー" className="flex w-14 shrink-0 flex-col items-center gap-2 border-r border-line py-3">
          <IconButton
            label="ワークスペース"
            aria-pressed={treeShown}
            onClick={() => setTreeShown((v) => !v)}
            className="aria-pressed:border-accent/40 aria-pressed:bg-selected aria-pressed:text-ink"
            icon={<FolderTree aria-hidden="true" className="size-5" strokeWidth={1.8} />}
          />
          <IconButton
            className="mt-auto"
            label="設定"
            onClick={() => setDialog("settings")}
            icon={<Settings aria-hidden="true" className="size-5" strokeWidth={1.8} />}
          />
        </nav>
        {treeShown && (
          <WorkspaceTree
            selectedAgentId={agent?.id ?? null}
            onSelect={(t, a) => select({ taskId: t.id, agentId: a?.id ?? null })}
            onAddAgent={(t) => setPromotingTaskId(t.id)}
            onNewTask={() => setDialog("task")}
            onNewWorkspace={() => setDialog("workspace")}
          />
        )}
        <main ref={mainRef} className="flex min-w-0 flex-1 flex-col">
          <WarningBanner />
          {task && agent ? (
            <ConversationPane
              key={agent.id}
              agent={agent}
              focusRequestId={openTarget?.agentId === agent.id ? openTarget.requestId : null}
              onFocused={() => setOpenTarget(null)}
              dialogOpen={dialogOpen}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                title={task ? "このタスクにはエージェントがいません" : "タスクかエージェントを選んでください"}
                description={task ? undefined : "左のツリーから選ぶと、ここに会話が出ます。"}
              />
            </div>
          )}
        </main>
      </div>
      <NewTaskDialog
        open={dialog === "task"}
        onOpenChange={closeDialog}
        workspace={task?.workspace}
        onCreated={(t) => select({ taskId: t.id, agentId: t.agents[0]?.id ?? null })}
      />
      <NewWorkspaceDialog open={dialog === "workspace"} onOpenChange={closeDialog} />
      <SettingsDialog open={dialog === "settings"} onOpenChange={closeDialog} />
      <CloseTaskDialog
        task={closingTask}
        onOpenChange={(open) => {
          if (!open) setClosingTaskId(null);
        }}
        // 閉じる間に通知から別の会話を開いていたら、その選択は残す
        onClosed={(taskId) => setSelection((s) => (s?.taskId === taskId ? null : s))}
      />
      <PromoteTaskDialog
        task={promotingTask}
        onOpenChange={(open) => {
          if (!open) setPromotingTaskId(null);
        }}
        // 先頭がオーケストレーター。その会話を開き、入力欄にフォーカスを置く
        onPromoted={(t) => {
          const orchestrator = t.agents[0]?.id ?? null;
          focusComposerOf.current = orchestrator;
          select({ taskId: t.id, agentId: orchestrator });
        }}
      />
    </div>
  );
}
