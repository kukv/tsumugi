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

export const States: StoryObj<typeof RadioGroup> = {
  render: () => (
    <div className="flex flex-col gap-6 p-6">
      <Demo />
      <Demo disabled />
    </div>
  ),
};
