import { useQuery } from "@tanstack/react-query";
import type { AgentView, ChoiceView, TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { ChoiceMenu } from "../model/ChoiceMenu";
import { enabledAIs } from "../model/enabledAIs";
import { useSettings } from "../settings/useSettings";
import { useSetModel, useSetSpawnModel } from "../task/useTaskActions";

// 会話の AI とモデルとエフォートを選ぶボタン。その会話だけに効く。
// リードの会話では、これから作るエージェント用のボタンも並べる
export function ModelPicker({ agent, task }: { agent: AgentView; task: TaskView }) {
  const own = useSetModel(agent.id);
  const spawn = useSetSpawnModel(task.id);
  const settings = useSettings();
  const ais = settings.data ? enabledAIs(settings.data.ai) : [agent.choice.ai];
  const applied = useApplied(agent.id, agent.choice);
  const spawnApplied = useApplied(agent.id, task.spawnChoice);
  const lead = agent.role === "lead";
  return (
    <>
      <ChoiceMenu
        label={lead ? "リード" : "モデル"}
        caption={lead}
        choice={agent.choice}
        ais={ais}
        started={agent.started}
        applied={applied}
        disabled={own.isPending}
        onChoose={own.mutate}
      />
      {lead && (
        <ChoiceMenu
          label="エージェント"
          caption
          choice={task.spawnChoice}
          ais={ais}
          applied={spawnApplied}
          disabled={spawn.isPending}
          onChoose={spawn.mutate}
        />
      )}
    </>
  );
}

function useApplied(agentId: string, choice: ChoiceView) {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.appliedModel(agentId, choice),
    queryFn: () => api.appliedModel(agentId, choice),
  }).data;
}
