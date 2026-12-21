import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ToolView } from "../../api/client";
import { WorkGroup } from "./WorkGroup";

const tool = (overrides: Partial<ToolView>): ToolView => ({
  id: "t",
  name: "mcp__plugin_tsumugi_ws__ws_msg",
  label: "メッセージを送る",
  input: "",
  output: "",
  isError: false,
  done: true,
  peer: "",
  text: "",
  ...overrides,
});

test("送れなかったメッセージは、作業をたたんだままでも分かり、開くと理由が出る", async () => {
  const user = userEvent.setup();
  render(
    <WorkGroup
      tools={[
        tool({ id: "a", peer: "br-cluster", text: "直して", output: "br-cluster に送りました" }),
        tool({ id: "b", peer: "zitadel-tf", text: "止めて", output: "いまの状態ではできません", isError: true }),
      ]}
    />,
  );

  expect(screen.getByText("送れなかったメッセージ 1 件")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /作業 2 件/ }));
  expect(screen.getByText("いまの状態ではできません")).toBeTruthy();
});

test("送れたメッセージだけなら、失敗の印は出ない", () => {
  render(<WorkGroup tools={[tool({ peer: "br-cluster", text: "直して" })]} />);
  expect(screen.queryByText(/送れなかった/)).toBeNull();
});

test("やり取りの行は、押すと本文の全体を改行つきで出し、もう一度押すと閉じる", async () => {
  const user = userEvent.setup();
  render(
    <WorkGroup
      tools={[tool({ id: "r", name: "tsumugi:received", label: "メッセージが届く", peer: "br-cluster", text: "【報告】\n直しました\nテストも通りました" })]}
    />,
  );
  await user.click(screen.getByRole("button", { name: /作業 1 件/ }));
  const row = screen.getByRole("button", { name: /^br-cluster 【報告】 直しました/ });
  expect(row.getAttribute("aria-expanded")).toBe("false");

  expect(row.nextElementSibling).toBeNull();

  await user.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(row.nextElementSibling?.textContent).toBe("【報告】\n直しました\nテストも通りました");

  await user.click(row);
  expect(row.nextElementSibling).toBeNull();
});
