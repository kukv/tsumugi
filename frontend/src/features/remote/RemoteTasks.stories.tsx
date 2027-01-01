import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AgentStatus, RemoteWorkspaceView } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { sampleActiveRemote, sampleRemote } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { RemoteTasks } from "./RemoteTasks";

// サイドバーの一覧と同じ幅の ul の中に描く
const meta: Meta<typeof RemoteTasks> = {
  title: "features/RemoteTasks",
  component: RemoteTasks,
  args: { selected: null, onOpen: () => {} },
  decorators: [
    (Story) => (
      <ul className="m-0 flex w-[260px] list-none flex-col gap-px px-2 py-0.5">
        <Story />
      </ul>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof RemoteTasks>;

const [peer] = sampleActiveRemote.peers;
const onePeer = async () => ({ ...sampleRemote, peers: [{ ...peer, name: "WIN-PC" }] });

const task = (title: string, status: AgentStatus | "unknown") => ({
  id: title,
  title,
  agents: [{ id: title, role: "agent" as const, status, closed: false, name: "", title: "" }],
});

const list: RemoteWorkspaceView[] = [
  {
    title: "仕事用",
    tasks: [task("在庫の集計", "waiting"), task("請求書の出力", "working"), task("知らない状態のタスク", "unknown")],
  },
  {
    title: "とても長い名前のワークスペース",
    tasks: [
      task("とても長いタスクの名前は途中で切る。".repeat(3), "idle"),
      task("長いワークスペース名と並ぶ対応待ちのタスク", "waiting"),
    ],
  },
];

export const 通常: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleRemote,
        peers: [
          { ...peer, name: "WIN-PC" },
          { ...peer, id: "peer-2", name: "long-pc-name-".repeat(5).slice(0, 64) },
        ],
      }),
      remoteTasks: async () => list,
    }),
  ],
};

export const 空: Story = { decorators: [withApi({ remoteStatus: onePeer, remoteTasks: async () => [] })] };

export const 読み込み中: Story = { decorators: [withApi({ remoteStatus: onePeer, remoteTasks: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ remoteStatus: onePeer, remoteTasks: failing })] };

export const 相手の版では使えない: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({ ...sampleRemote, peers: [{ ...peer, name: "WIN-PC", canListTasks: false }] }),
    }),
  ],
};

// リードのいるタスク。選ぶと、エージェントの行が下に並ぶ
const team: RemoteWorkspaceView[] = [
  {
    title: "仕事用",
    tasks: [
      {
        id: "team",
        title: "在庫の集計",
        agents: [
          { id: "lead", role: "lead", status: "working", closed: false, name: "lead", title: "lead" },
          { id: "api", role: "agent", status: "waiting", closed: false, name: "shop-api", title: "API" },
          { id: "web", role: "agent", status: "idle", closed: false, name: "shop-web", title: "shop-web" },
          { id: "old", role: "agent", status: "stopped", closed: true, name: "shop-old", title: "shop-old" },
        ],
      },
    ],
  },
];
const selected = { peerId: peer.id, peerName: "WIN-PC", taskId: "team", agentId: "lead" };
const withTeam = [withApi({ remoteStatus: onePeer, remoteTasks: async () => team })];

export const 選んでいる: Story = { args: { selected }, decorators: withTeam };

export const エージェントの行: Story = { args: { selected: { ...selected, agentId: "api" } }, decorators: withTeam };
