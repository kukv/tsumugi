import type { AgentView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";

type Props = {
  agent: AgentView;
  onOpenChange: (open: boolean) => void;
  onCloseAgent: (agent: AgentView) => void;
};

// 動いているエージェントが止まることを、クローズの前に確かめる
export function CloseAgentDialog({ agent, onOpenChange, onCloseAgent }: Props) {
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="エージェントをクローズ"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" onClick={() => onCloseAgent(agent)}>
            クローズ
          </Button>
        </>
      }
    >
      <p className="m-0">{agent.title} は動いています。クローズすると停止します。</p>
    </Dialog>
  );
}
