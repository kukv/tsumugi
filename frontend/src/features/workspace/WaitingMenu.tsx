import type { ReactElement } from "react";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { Popover, PopoverItem } from "../../ui/Popover";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { agentLabel } from "./agentStatus";
import { waitingMembers } from "./workspaceOrder";

type Props = {
  workspaces: WorkspaceView[];
  trigger: ReactElement;
  onPick: (task: TaskView, agent: AgentView) => void;
};

// 全ワークスペースの返事待ちの一覧。押すとその会話へ移る
export function WaitingMenu({ workspaces, trigger, onPick }: Props) {
  const waiting = waitingMembers(workspaces);
  return (
    <Popover label="返事待ち" width={320} trigger={trigger}>
      <p className="m-0 px-2 pt-1 pb-1.5 text-2xs font-semibold text-ink-sub">返事待ち</p>
      {waiting.length === 0 && <p className="m-0 px-2 pt-1 pb-3 text-ink-sub">いまは誰も待っていません。</p>}
      {waiting.map(({ task, agent }) => (
        <PopoverItem key={agent.id} onSelect={() => onPick(task, agent)}>
          <span className="flex items-center gap-2.5 py-2">
            <StatusGlyph status={agent.status} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{agentLabel(agent)}</span>{" "}
              <span className="truncate text-2xs text-ink-sub">
                {task.workspace} / {task.title}
              </span>
            </span>
          </span>
        </PopoverItem>
      ))}
    </Popover>
  );
}
