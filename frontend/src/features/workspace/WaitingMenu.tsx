import type { ReactElement } from "react";
import type { AgentView, TaskView } from "../../api/client";
import { isLocal, machineName } from "../../app/machines";
import { Popover, PopoverItem } from "../../ui/Popover";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { agentLabel } from "./agentStatus";
import type { MachineWorkspaces } from "./useTree";
import { waitingMembers } from "./workspaceOrder";

type Props = {
  machines: MachineWorkspaces[];
  trigger: ReactElement;
  onPick: (machine: string, task: TaskView, agent: AgentView) => void;
};

// 全ワークスペースの返事待ちの一覧。押すとその会話へ移る。手元以外の PC のものには、PC の名前も出す
export function WaitingMenu({ machines, trigger, onPick }: Props) {
  const waiting = waitingMembers(machines);
  return (
    <Popover label="対応待ち" width={320} trigger={trigger}>
      <p className="m-0 px-2 pt-1 pb-1.5 text-2xs font-semibold text-ink-sub">対応待ち</p>
      {waiting.length === 0 && <p className="m-0 px-2 pt-1 pb-3 text-ink-sub">対応待ちはありません</p>}
      {waiting.map(({ machine, workspace, task, agent }) => (
        <PopoverItem key={`${machine.id}/${agent.id}`} onSelect={() => onPick(machine.id, task, agent)}>
          <span className="flex items-center gap-2.5 py-2">
            <StatusGlyph status={agent.status} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{agentLabel(agent)}</span>{" "}
              <span className="truncate text-2xs text-ink-sub">
                {workspace.title} / {task.title}
              </span>
              {!isLocal(machine) && (
                <>
                  {" "}
                  <span className="truncate text-2xs text-ink-sub">{machineName(machine)}</span>
                </>
              )}
            </span>
          </span>
        </PopoverItem>
      ))}
    </Popover>
  );
}
