import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleTask } from "../../testing/samples";
import { ArchiveTaskDialog } from "./ArchiveTaskDialog";

const meta: Meta<typeof ArchiveTaskDialog> = {
  title: "features/ArchiveTaskDialog",
  component: ArchiveTaskDialog,
  args: { task: sampleTask, onOpenChange: () => {}, onArchive: () => {} },
};
export default meta;

export const 通常: StoryObj<typeof ArchiveTaskDialog> = {};
