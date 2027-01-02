import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { cx } from "../../ui/cx";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { agentLabel } from "./agentStatus";
import { focusRing } from "./SidebarRow";
import { waitingMembers } from "./workspaceOrder";

type Props = {
  workspaces: WorkspaceView[];
  onPick: (task: TaskView, agent: AgentView) => void;
};

// 全ワークスペースの返事待ちの一覧。押すとその会話へ移る
export function WaitingList({ workspaces, onPick }: Props) {
  const waiting = waitingMembers(workspaces);
  if (waiting.length === 0) return <p className="m-0 px-2 py-1 text-ink-sub">対応待ちはありません</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-px p-0">
      {waiting.map(({ workspace, task, agent }) => (
        <li key={agent.id}>
          <button
            type="button"
            onClick={() => onPick(task, agent)}
            className={cx(
              "flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left hover:bg-hover hover:[--color-ink-sub:var(--color-ink)]",
              focusRing,
            )}
          >
            <StatusGlyph status={agent.status} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{agentLabel(agent)}</span>{" "}
              <span className="truncate text-2xs text-ink-sub">
                {workspace.title} / {task.title}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
