import type { AgentView, TaskView } from "../../api/client";
import { drag } from "../../ui/drag";
import { Activities } from "./Activities";
import { ContextList } from "./ContextList";
import { Outcomes } from "./Outcomes";

// 会話の右の欄。上にコンテキストの使用率(クローズ済みのエージェントは出さない)、
// 次に開いている会話(agent)が動かしているサブエージェントとプロセス、下に成果
export function SidePanel({
  task,
  agent,
  onOpen,
}: {
  task: TaskView;
  agent: AgentView | null;
  onOpen: (agent: AgentView) => void;
}) {
  return (
    <aside
      aria-label="タスクの様子"
      className="flex w-[290px] shrink-0 flex-col overflow-hidden rounded-pane bg-surface shadow-pane"
    >
      {/* 右上に欄を開閉するボタンが重なるので、上端の帯には何も置かず、窓を動かす場所にする */}
      <div style={drag} className="h-11 shrink-0" />
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pt-0.5 pb-3">
        <h2 className="m-0 px-1.5 text-ui font-semibold text-ink">コンテキスト</h2>
        <ContextList agents={task.agents.filter((a) => !a.closed)} onOpen={onOpen} />
        {agent && <Activities agent={agent} />}
        <Outcomes rows={task.outcomes} />
      </div>
    </aside>
  );
}
