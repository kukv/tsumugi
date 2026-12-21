import type { Meta, StoryObj } from "@storybook/react-vite";
import { Plus } from "lucide-react";
import { userEvent } from "storybook/test";
import { IconButton } from "./IconButton";
import { StatusDot } from "./StatusDot";
import { TreeItem } from "./TreeItem";

const meta: Meta<typeof TreeItem> = { title: "ui/TreeItem", component: TreeItem };
export default meta;

// 見出し(開・閉)/ タスク / エージェント(通常・選択中・返事待ち)
export const States: StoryObj<typeof TreeItem> = {
  render: () => (
    <div className="flex w-[270px] flex-col gap-1 bg-surface p-2.5">
      <TreeItem depth={0} heading label="home-lab" expanded onClick={() => {}} />
      <TreeItem depth={1} label="fix-zitadel-login" onClick={() => {}} />
      <TreeItem depth={2} label="br-cluster" marker={<StatusDot status="working" />} note="作業中" onClick={() => {}} />
      <TreeItem
        depth={2}
        label="zitadel-tf"
        marker={<StatusDot status="waiting" />}
        note="返事待ち"
        noteTone="waiting"
        selected
        onClick={() => {}}
      />
      <TreeItem depth={2} label="structure" marker={<StatusDot status="stopped" />} note="停止中" onClick={() => {}} />
      <TreeItem depth={0} heading label="task-mgmt" expanded={false} onClick={() => {}} />
    </div>
  ),
};

const addAgent = (labelId: string) => (
  <IconButton
    size="sm"
    label="エージェントを追加"
    aria-describedby={labelId}
    onClick={() => {}}
    icon={<Plus aria-hidden="true" className="size-3.5" strokeWidth={2} />}
  />
);

// 右端の操作つきの行(ソロのタスクの「＋」)。マウスを乗せると出る。長い名前は「＋」の手前で切れる
function WithAction() {
  return (
    <div className="flex w-[270px] flex-col gap-1 bg-surface p-2.5">
      <TreeItem depth={0} heading label="home-lab" expanded onClick={() => {}} />
      <TreeItem depth={1} label="fix-zitadel-login" action={addAgent} onClick={() => {}} />
      <TreeItem depth={2} label="zitadel-tf" marker={<StatusDot status="waiting" />} note="返事待ち" noteTone="waiting" onClick={() => {}} />
      <TreeItem
        depth={1}
        label="feat/unify-oidc-callback-and-redirect-uris-across-clusters"
        action={addAgent}
        onClick={() => {}}
      />
      <TreeItem depth={2} label="br-cluster" marker={<StatusDot status="working" />} note="作業中" onClick={() => {}} />
      {/* 操作の無い行(オーケストレーターのいるタスク)と、名前の切れる位置を比べる */}
      <TreeItem depth={1} label="feat/unify-oidc-callback-and-redirect-uris-across-clusters" onClick={() => {}} />
    </div>
  );
}

export const 操作つき: StoryObj<typeof TreeItem> = { render: () => <WithAction /> };

// キーボードで行に来たときも「＋」が出る
export const 操作つき_行にフォーカス: StoryObj<typeof TreeItem> = {
  render: () => <WithAction />,
  play: async () => {
    await userEvent.tab();
    await userEvent.tab();
  },
};

// 「＋」そのものにフォーカスしたとき
export const 操作つき_操作にフォーカス: StoryObj<typeof TreeItem> = {
  render: () => <WithAction />,
  play: async () => {
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
  },
};
