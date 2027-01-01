import { skipToken, useQuery } from "@tanstack/react-query";
import type { AgentView, SpawnChoiceView, TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { ChoiceMenu } from "../model/ChoiceMenu";
import { enabledAIs } from "../model/enabledAIs";
import { autoChoice, isFixed } from "../model/labels";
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
          onChooseAuto={() => spawn.mutate(autoChoice)}
        />
      )}
    </>
  );
}

// 自動なら、使われるものが決まっていないので聞かない
function useApplied(agentId: string, choice: SpawnChoiceView) {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.appliedModel(agentId, choice),
    queryFn: isFixed(choice) ? () => api.appliedModel(agentId, choice) : skipToken,
  }).data;
}
