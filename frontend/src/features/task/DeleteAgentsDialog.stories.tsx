import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { cleanRemains, sampleTeamTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { DeleteAgentsDialog } from "./DeleteAgentsDialog";

const agents = sampleTeamTask.agents.slice(1).map((a) => ({ ...a, status: "stopped" as const, closed: true }));
const dirty = (id: string) => ({
  ...cleanRemains(id),
  uncommitted: ["main.tf", "variables.tf"],
  unpushed: 2,
  disposable: false,
});

const meta: Meta<typeof DeleteAgentsDialog> = {
  title: "features/DeleteAgentsDialog",
  component: DeleteAgentsDialog,
  args: { agents: agents.slice(0, 1), onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof DeleteAgentsDialog>;

export const 通常: Story = { decorators: [withApi()] };

// 失うものは無いので、破棄を選ばせずに消せる
export const 未pushのコミットだけ: Story = {
  decorators: [withApi({ checkDeleteAgents: async (ids) => ids.map((id) => ({ ...cleanRemains(id), unpushed: 2 })) })],
};

export const 変更が残っている: Story = {
  decorators: [withApi({ checkDeleteAgents: async (ids) => ids.map(dirty) })],
};

// 「すべて削除」で、変更のあるものと無いものが混ざっている
export const まとめて削除: Story = {
  args: { agents },
  decorators: [withApi({ checkDeleteAgents: async ([first, ...rest]) => [dirty(first), ...rest.map(cleanRemains)] })],
};

export const 読み込み中: Story = { decorators: [withApi({ checkDeleteAgents: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ checkDeleteAgents: failing })] };
