import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ActivityView, ContextUsageView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleLeadTask, sampleLead, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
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

// リードは 42%、aurora は枠を超えて 112%、warden-tf はまだ取れていない
const contextUsage = async (agentId: string): Promise<ContextUsageView> => {
  if (agentId === sampleLead.id) return { known: true, percent: 42, tokens: 84_000, maxTokens: 200_000, high: false };
  if (agentId === sampleTeamAgent.id)
    return { known: true, percent: 112, tokens: 224_000, maxTokens: 200_000, high: true };
  return { known: false, percent: 0, tokens: 0, maxTokens: 0, high: false };
};

const activities = async (agentId: string): Promise<ActivityView[]> => {
  if (agentId === sampleLead.id)
    return [
      { id: "1", kind: "subagent", description: "コールバックの呼び出し元を調査", detail: "Explore", background: true },
      { id: "2", kind: "job", description: "型検査", detail: "bun run typecheck", background: false },
    ];
  if (agentId === sampleTeamAgent.id)
    return [
      { id: "1", kind: "job", description: "テストを実行", detail: "bun run test", background: false },
      { id: "2", kind: "job", description: "開発サーバーを起動", detail: "bun run dev", background: true },
    ];
  return [];
};

export const 通常: Story = { decorators: [withApi({ contextUsage, activities })] };

// リードだけで、エージェントがまだいない
export const 空: Story = { args: { task: sampleLeadTask }, decorators: [withApi({ contextUsage })] };

// 使用率も成果も動かしているものも読めなくても、名前は出す
export const 読み込み失敗: Story = {
  decorators: [withApi({ contextUsage: failing, activities: failing, changes: failing, pullRequest: failing })],
};
