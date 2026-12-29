import { CircleCheck, RotateCcw } from "lucide-react";
import type { ReactElement } from "react";
import type { AgentView } from "../../api/client";
import { Popover, PopoverItem } from "../../ui/Popover";

// エージェントのメニューの操作
export type AgentActions = {
  onCloseAgent: (agent: AgentView) => void;
  onReopenAgent: (agent: AgentView) => void;
};

// サイドバーのエージェントの行のメニュー
export function AgentMenu({
  agent,
  trigger,
  onCloseAgent,
  onReopenAgent,
}: { agent: AgentView; trigger: ReactElement } & AgentActions) {
  return (
    <Popover label={agent.title} trigger={trigger} width={240}>
      {agent.closed ? (
        <PopoverItem icon={RotateCcw} onSelect={() => onReopenAgent(agent)}>
          エージェントを再開
        </PopoverItem>
      ) : (
        <PopoverItem icon={CircleCheck} onSelect={() => onCloseAgent(agent)}>
          エージェントをクローズ
        </PopoverItem>
      )}
    </Popover>
  );
}
