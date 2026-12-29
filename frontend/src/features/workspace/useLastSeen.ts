import { useCallback, useEffect, useState } from "react";
import type { AgentView, TaskView } from "../../api/client";
import { type LastSeen, parseLastSeen } from "./lastSeen";

const key = "tsumugi.lastSeen";

function load(): LastSeen {
  try {
    return parseLastSeen(localStorage.getItem(key));
  } catch {
    // localStorage を使えない
    return parseLastSeen(null);
  }
}

function save(seen: LastSeen) {
  try {
    localStorage.setItem(key, JSON.stringify(seen));
  } catch {
    // 保存できなくても、起動しているあいだは state で動く
  }
}

// 最後に見ていたワークスペースとタスクとエージェント。画面の好みとして localStorage に残す
export function useLastSeen() {
  const [seen, setSeen] = useState<LastSeen>(load);
  useEffect(() => save(seen), [seen]);

  const seeTask = useCallback((task: TaskView, agent: AgentView | null) => {
    setSeen((prev) => ({
      workspace: task.workspace,
      tasks: { ...prev.tasks, [task.workspace]: { taskId: task.id, agentId: agent?.id ?? null } },
    }));
  }, []);
  const seeWorkspace = useCallback((name: string) => setSeen((prev) => ({ ...prev, workspace: name })), []);

  // 閉じたワークスペースを見ていたら next へ移る。閉じるあいだに通知から別の会話へ移っていたら、そのままにする
  const leaveWorkspace = useCallback(
    (closed: string, next: string) =>
      setSeen((prev) => (prev.workspace === null || prev.workspace === closed ? { ...prev, workspace: next } : prev)),
    [],
  );

  return { seen, seeTask, seeWorkspace, leaveWorkspace };
}
