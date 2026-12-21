import type { Meta, StoryObj } from "@storybook/react-vite";
import { TextField } from "./TextField";

const meta: Meta<typeof TextField> = { title: "ui/TextField", component: TextField };
export default meta;

export const States: StoryObj<typeof TextField> = {
  render: () => (
    <div className="flex w-80 flex-col gap-3 p-6">
      <TextField label="タスク名" defaultValue="fix-zitadel-login" />
      <TextField label="ターミナルを開くコマンド" defaultValue="open -a Terminal {script}" hint="{script} が、実行するスクリプトのパスに置き換わります" />
      <TextField label="ブランチ" defaultValue="fix..login" error="ブランチ名に .. は使えません" />
      <TextField label="ワークスペース" defaultValue="home-lab" disabled />
      <TextField label="リポを探す" placeholder="github.com/..." />
    </div>
  ),
};
