import { CircleCheck, RotateCcw, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import type { AgentView } from "../../api/client";
import { Popover, PopoverItem } from "../../ui/Popover";

// エージェントのメニューの操作
export type AgentActions = {
  onCloseAgent: (agent: AgentView) => void;
  onReopenAgent: (agent: AgentView) => void;
  // クローズ済みのものだけを渡す
  onDeleteAgents: (agents: AgentView[]) => void;
};

// サイドバーのエージェントの行のメニュー
export function AgentMenu({
  agent,
  trigger,
  onCloseAgent,
  onReopenAgent,
  onDeleteAgents,
}: { agent: AgentView; trigger: ReactElement } & AgentActions) {
  return (
    <Popover label={agent.title} trigger={trigger} width={240}>
      {agent.closed ? (
        <>
          <PopoverItem icon={RotateCcw} onSelect={() => onReopenAgent(agent)}>
            エージェントを再開
          </PopoverItem>
          <PopoverItem icon={Trash2} onSelect={() => onDeleteAgents([agent])}>
            エージェントを削除
          </PopoverItem>
        </>
      ) : (
        <PopoverItem icon={CircleCheck} onSelect={() => onCloseAgent(agent)}>
          エージェントをクローズ
        </PopoverItem>
      )}
    </Popover>
  );
}
