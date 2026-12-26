import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ContextUsageView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleOrchestratedTask, sampleOrchestrator, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { SidePanel } from "./SidePanel";

const meta: Meta<typeof SidePanel> = {
  title: "features/SidePanel",
  component: SidePanel,
  args: { task: sampleTeamTask, onOpen: () => {} },
  decorators: [
    (Story) => (
      <div className="flex h-svh bg-ground p-1.5">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof SidePanel>;

// オーケストレーターは 42%、aurora は枠を超えて 112%、warden-tf はまだ取れていない
const contextUsage = async (agentId: string): Promise<ContextUsageView> => {
  if (agentId === sampleOrchestrator.id)
    return { known: true, percent: 42, tokens: 84_000, maxTokens: 200_000, high: false };
  if (agentId === sampleTeamAgent.id)
    return { known: true, percent: 112, tokens: 224_000, maxTokens: 200_000, high: true };
  return { known: false, percent: 0, tokens: 0, maxTokens: 0, high: false };
};

export const 通常: Story = { decorators: [withApi({ contextUsage })] };

// オーケストレーターだけで、エージェントがまだいない
export const 空: Story = { args: { task: sampleOrchestratedTask }, decorators: [withApi({ contextUsage })] };

// 使用率も成果も読めなくても、名前は出す
export const 読み込み失敗: Story = {
  decorators: [withApi({ contextUsage: failing, changes: failing, pullRequest: failing })],
};
