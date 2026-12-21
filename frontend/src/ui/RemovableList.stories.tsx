import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { RadioGroup } from "./RadioGroup";
import { RemovableList } from "./RemovableList";

const meta: Meta<typeof RemovableList> = { title: "ui/RemovableList", component: RemovableList };
export default meta;

const repos = ["github.com/kukv/zitadel-tf", "github.com/kukv/br-cluster", "github.com/kukv/tsumugi"];

// × で外すと、次(無ければ前)の × にフォーカスが移る
function Demo({ disabled, withDetail }: { disabled?: boolean; withDetail?: boolean }) {
  const [items, setItems] = useState(repos);
  const [base, setBase] = useState("");
  return (
    <RemovableList
      label="選んだリポ"
      items={items.map((value, i) => ({
        value,
        label: value,
        detail:
          withDetail && i === 1 ? (
            <RadioGroup
              label="元にするブランチ"
              options={["main", "develop"].map((b) => ({ value: b, label: b }))}
              value={base}
              onValueChange={setBase}
              disabled={disabled}
            />
          ) : undefined,
      }))}
      onRemove={(value) => setItems((prev) => prev.filter((v) => v !== value))}
      disabled={disabled}
    />
  );
}

export const States: StoryObj<typeof RemovableList> = {
  render: () => (
    <div className="flex max-w-md flex-col gap-6 p-6">
      <Demo />
      <Demo withDetail />
      <Demo withDetail disabled />
    </div>
  ),
};
