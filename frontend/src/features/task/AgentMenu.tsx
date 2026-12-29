import { CircleCheck, RotateCcw } from "lucide-react";
import type { ReactElement } from "react";
import type { AgentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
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
  // つながっていない PC のエージェントは変えられない
  const disabled = !useApp().online;
  return (
    <Popover label={agent.title} trigger={trigger} width={240}>
      {agent.closed ? (
        <PopoverItem icon={RotateCcw} disabled={disabled} onSelect={() => onReopenAgent(agent)}>
          エージェントを再開
        </PopoverItem>
      ) : (
        <PopoverItem icon={CircleCheck} disabled={disabled} onSelect={() => onCloseAgent(agent)}>
          エージェントをクローズ
        </PopoverItem>
      )}
    </Popover>
  );
}
