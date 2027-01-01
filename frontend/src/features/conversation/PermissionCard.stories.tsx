import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError, type ItemView } from "../../api/client";
import { sampleAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { PermissionCard } from "./PermissionCard";

const item: ItemView = {
  kind: "permission",
  at: "2026-12-20T10:01:10Z",
  role: "",
  text: "",
  from: "",
  to: "",
  outgoing: false,
  failure: "",
  messageId: "",
  rewritable: false,
  via: "",
  attachments: [],
  requestId: "req_01",
  toolName: "Bash",
  input: '{"command":"git push -u origin fix-warden-login"}',
  permission: "pending",
  questions: [],
  tools: [],
};

const meta: Meta<typeof PermissionCard> = {
  title: "features/PermissionCard",
  component: PermissionCard,
  args: { agentId: sampleAgent.id, item },
  decorators: [
    (Story) => (
      <div className="w-[620px] p-6">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof PermissionCard>;

export const 対応待ち: Story = { decorators: [withApi()] };

// サンドボックスが許可リストに無い先へつなぐ前の確認
export const つなぐ先の確認: Story = {
  args: { item: { ...item, toolName: "SandboxNetworkAccess", input: '{"host":"example.com"}' } },
  decorators: [withApi()],
};

// サンドボックスの外でアプリを起動する前の確認
export const 起動の確認: Story = {
  args: {
    item: { ...item, toolName: "mcp__tsumugi__ws_launch", input: '{"command":"mise run dev","worktree":"aurora"}' },
  },
  decorators: [withApi()],
};

// どの AI も使用率が高いときに、エージェントを作る前の確認
export const エージェントを作る確認: Story = {
  args: {
    item: {
      ...item,
      toolName: "mcp__tsumugi__ws_spawn",
      input: JSON.stringify({
        title: "通知の文言を修正",
        reason: "Claude の週の使用率が 92%、OpenAI は上限に達しています",
        ai: "Claude",
      }),
    },
  },
  decorators: [withApi()],
};

export const 許可した: Story = { args: { item: { ...item, permission: "allow" } }, decorators: [withApi()] };

export const 拒否した: Story = { args: { item: { ...item, permission: "deny" } }, decorators: [withApi()] };

export const 無効になった: Story = { args: { item: { ...item, permission: "expired" } }, decorators: [withApi()] };

// 押すと返事を送れなかった文が下に出る
export const 返事を送れない: Story = {
  decorators: [withApi({ respondPermission: () => Promise.reject(new ApiError("not_found", "見つかりません")) })],
};
