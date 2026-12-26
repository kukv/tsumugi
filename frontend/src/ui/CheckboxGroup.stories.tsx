import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { CheckboxGroup } from "./CheckboxGroup";

const meta: Meta<typeof CheckboxGroup> = { title: "ui/CheckboxGroup", component: CheckboxGroup };
export default meta;

const checks = [
  { value: "test", label: "テストを流す", description: "go test ./... と npm test" },
  { value: "lint", label: "lint を流す", description: "golangci-lint と ESLint" },
  { value: "build", label: "ビルドする" },
];

function Demo({ disabled }: { disabled?: boolean }) {
  const [value, setValue] = useState(["test"]);
  return (
    <CheckboxGroup label="確認すること" options={checks} value={value} onValueChange={setValue} disabled={disabled} />
  );
}

export const States: StoryObj<typeof CheckboxGroup> = {
  render: () => (
    <div className="flex flex-col gap-6 p-6">
      <Demo />
      <Demo disabled />
    </div>
  ),
};
