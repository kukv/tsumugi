import type { Meta, StoryObj } from "@storybook/react-vite";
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
