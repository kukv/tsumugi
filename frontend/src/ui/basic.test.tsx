import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { RadioGroup } from "./RadioGroup";
import { RemovableList } from "./RemovableList";

describe("基本部品", () => {
  it("Dialog は Escape で閉じ、閉じたら onOpenChange(false)", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            onOpenChange(next);
          }}
          title="新しいタスク"
        >
          <p>中身</p>
        </Dialog>
      );
    }
    render(<Harness />);
    expect(screen.getByRole("dialog", { name: "新しいタスク" })).toBeTruthy();

    await user.keyboard("{Escape}");

    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("RadioGroup は矢印キーで選択が移る", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState("github.com/kukv/tsumugi");
      return (
        <RadioGroup
          label="リポ"
          value={value}
          onValueChange={(next) => {
            setValue(next);
            onValueChange(next);
          }}
          options={[
            { value: "github.com/kukv/tsumugi", label: "tsumugi" },
            { value: "github.com/kukv/relaydesk", label: "relaydesk" },
          ]}
        />
      );
    }
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "リポ" })).toBeTruthy();

    // 選ばれている項目にフォーカスが入り、↓ で次の項目が選ばれる。
    // Radix はキーを押している間にフォーカスが移った項目を選ぶ(移すのは setTimeout の後)ので、離すのは選ばれてから
    await user.tab();
    await user.keyboard("{ArrowDown>}");
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "relaydesk" }).getAttribute("aria-checked")).toBe("true"),
    );
    await user.keyboard("{/ArrowDown}");

    expect(screen.getByRole("radio", { name: "tsumugi" }).getAttribute("aria-checked")).toBe("false");
    expect(onValueChange).toHaveBeenLastCalledWith("github.com/kukv/relaydesk");
  });

  it("RemovableList は外さなかった項目の次へ、後の描き直しでフォーカスを移さない", async () => {
    const user = userEvent.setup();
    const items = [
      { value: "a", label: "a" },
      { value: "b", label: "b" },
    ];
    // 置く側が外さない(onRemove で何もしない)
    const { rerender } = render(<RemovableList label="一覧" items={items} onRemove={() => {}} />);
    await user.click(screen.getByRole("button", { name: "a を外す" }));
    screen.getByRole("button", { name: "a を外す" }).focus();

    rerender(<RemovableList label="一覧" items={[...items]} onRemove={() => {}} />);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "a を外す" }));
  });
});
