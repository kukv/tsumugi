import { useCallback, useEffect, useState } from "react";
import type { AgentView, TaskView } from "../../api/client";
import { localMachine, storageKey } from "../../app/machines";
import { type LastSeen, parseLastSeen } from "./lastSeen";

const key = "tsumugi.lastSeen";
const machineKey = "tsumugi.lastMachine";

function read(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    // localStorage を使えない
    return null;
  }
}

function write(name: string, value: string) {
  try {
    localStorage.setItem(name, value);
  } catch {
    // 保存できなくても、起動しているあいだは state で動く
  }
}

const load = (machine: string): LastSeen => parseLastSeen(read(storageKey(key, machine)));

type State = {
  // 最後に見ていた PC
  machine: string;
  // PC ごとの、最後に見ていたもの。まだ読んでいない PC は無い
  seen: Record<string, LastSeen>;
};

function loadState(): State {
  const machine = read(machineKey) ?? localMachine;
  return { machine, seen: { [machine]: load(machine) } };
}

// 最後に見ていた PC と、PC ごとのワークスペースとタスクとエージェント。画面の好みとして localStorage に残す
export function useLastSeen() {
  const [state, setState] = useState<State>(loadState);
  useEffect(() => {
    // 手元のまま変えていなければ、PC は書かない
    if (state.machine !== localMachine || read(machineKey) !== null) write(machineKey, state.machine);
    for (const [machine, seen] of Object.entries(state.seen)) write(storageKey(key, machine), JSON.stringify(seen));
  }, [state]);

  const update = useCallback(
    (machine: string, viewing: string | null, change: (seen: LastSeen) => LastSeen) =>
      setState((prev) => ({
        machine: viewing ?? prev.machine,
        seen: { ...prev.seen, [machine]: change(prev.seen[machine] ?? load(machine)) },
      })),
    [],
  );

  // PC だけを移る。その PC で最後に見ていたものを出す
  const seeMachine = useCallback(
    (machine: string) => setState((prev) => (prev.machine === machine ? prev : { ...prev, machine })),
    [],
  );
  const seeTask = useCallback(
    (machine: string, task: TaskView, agent: AgentView | null) =>
      update(machine, machine, (seen) => ({
        workspace: task.workspace,
        tasks: { ...seen.tasks, [task.workspace]: { taskId: task.id, agentId: agent?.id ?? null } },
      })),
    [update],
  );
  const seeWorkspace = useCallback(
    (machine: string, name: string) => update(machine, machine, (seen) => ({ ...seen, workspace: name })),
    [update],
  );

  // 閉じたワークスペースを見ていたら next へ移る。閉じるあいだに通知から別の会話へ移っていたら、そのままにする
  const leaveWorkspace = useCallback(
    (machine: string, closed: string, next: string) =>
      update(machine, null, (seen) =>
        seen.workspace === null || seen.workspace === closed ? { ...seen, workspace: next } : seen,
      ),
    [update],
  );

  return {
    lastMachine: state.machine,
    seenOf: (machine: string) => state.seen[machine] ?? load(machine),
    seeMachine,
    seeTask,
    seeWorkspace,
    leaveWorkspace,
  };
}
