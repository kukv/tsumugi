import type { AgentView, TaskView } from "../../api/client";
import { drag } from "../../ui/drag";
import { ContextList } from "./ContextList";
import { Outcomes } from "./Outcomes";

// 会話の右の欄。上にコンテキストの使用率、下に成果
export function SidePanel({ task, onOpen }: { task: TaskView; onOpen: (agent: AgentView) => void }) {
  // 成果にオーケストレーターは入れない(ブランチを持たない)
  const members = task.agents.filter((a) => a.role !== "orchestrator");
  return (
    <aside
      aria-label="タスクの様子"
      className="flex w-[290px] shrink-0 flex-col overflow-hidden rounded-pane bg-surface shadow-pane"
    >
      {/* 右上に欄を開閉するボタンが重なるので、見出しの帯は窓を動かす場所にする */}
      <div style={drag} className="flex h-11 shrink-0 items-center px-4">
        <h2 className="m-0 text-ui font-semibold text-ink">コンテキスト</h2>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pt-0.5 pb-3">
        <ContextList agents={task.agents} onOpen={onOpen} />
        <Outcomes agents={members} />
      </div>
    </aside>
  );
}
