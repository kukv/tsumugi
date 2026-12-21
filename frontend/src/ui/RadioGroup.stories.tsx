import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { RadioGroup } from "./RadioGroup";

const meta: Meta<typeof RadioGroup> = { title: "ui/RadioGroup", component: RadioGroup };
export default meta;

const repos = [
  { value: "github.com/kukv/zitadel-tf", label: "github.com/kukv/zitadel-tf" },
  { value: "github.com/kukv/br-cluster", label: "github.com/kukv/br-cluster" },
  { value: "github.com/kukv/structure", label: "github.com/kukv/structure" },
];

function Demo({ disabled }: { disabled?: boolean }) {
  const [value, setValue] = useState(repos[0].value);
  return <RadioGroup label="リポ" options={repos} value={value} onValueChange={setValue} disabled={disabled} />;
}

const colors = [
  { value: "赤", label: "赤", description: "暖色" },
  { value: "青", label: "青", description: "寒色" },
];

function WithDescription() {
  const [value, setValue] = useState("");
  return <RadioGroup label="好きな色は？" options={colors} value={value} onValueChange={setValue} />;
}

export const States: StoryObj<typeof RadioGroup> = {
  render: () => (
    <div className="flex flex-col gap-6 p-6">
      <Demo />
      <Demo disabled />
      <WithDescription />
    </div>
  ),
};
