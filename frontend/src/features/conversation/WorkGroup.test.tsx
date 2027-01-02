import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ToolView } from "../../api/client";
import { WorkGroup } from "./WorkGroup";

const tool = (overrides: Partial<ToolView>): ToolView => ({
  id: "t",
  name: "mcp__plugin_tsumugi_ws__ws_msg",
  label: "メッセージを送信",
  input: "",
  output: "",
  isError: false,
  done: true,
  peer: "",
  text: "",
  ...overrides,
});

test("失敗したやり取り(送れなかった、作れなかった)は、作業をたたんだままでも件数が分かり、開くと理由が出る", async () => {
  const user = userEvent.setup();
  render(
    <WorkGroup
      tools={[
        tool({ id: "a", peer: "aurora", text: "直して", output: "aurora に送りました" }),
        tool({ id: "b", peer: "warden-tf", text: "止めて", output: "いまの状態ではできません", isError: true }),
        tool({
          id: "c",
          name: "mcp__plugin_tsumugi_ws__ws_spawn",
          label: "エージェントを作成",
          peer: "br-cloudflare",
          text: "調べて",
          output: "エージェントは 5 体までです",
          isError: true,
        }),
        tool({ id: "d", name: "Bash", label: "Bash", input: '{"command":"false"}', output: "exit 1", isError: true }),
      ]}
    />,
  );

  // 道具の失敗(Bash)は数えない
  expect(screen.getByText("失敗 2 件")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /作業 4 件/ }));
  expect(screen.getByText("いまの状態ではできません")).toBeTruthy();
  expect(screen.getByText("エージェントは 5 体までです")).toBeTruthy();
});

test("ガードが断った編集は、開くと断った理由が出る", async () => {
  const user = userEvent.setup();
  const reason = "tsumugi: 担当の worktree（/w/api）の外のファイルは編集できません。";
  render(
    <WorkGroup
      tools={[
        tool({ name: "Write", label: "Write", input: '{"file_path":"/w/web/a"}', output: reason, isError: true }),
      ]}
    />,
  );
  await user.click(screen.getByRole("button", { name: /作業 1 件/ }));
  expect(screen.getByText(reason)).toBeTruthy();
});

test("やり取りがすべてうまくいっていれば、失敗の印は出ない", () => {
  render(<WorkGroup tools={[tool({ peer: "aurora", text: "直して" })]} />);
  expect(screen.queryByText(/失敗/)).toBeNull();
});

test("やり取りの行は、押すと本文の全体を改行つきで出し、もう一度押すと閉じる", async () => {
  const user = userEvent.setup();
  render(
    <WorkGroup
      tools={[
        tool({
          id: "r",
          name: "tsumugi:received",
          label: "メッセージを受信",
          peer: "aurora",
          text: "【報告】\n直しました\nテストも通りました",
        }),
      ]}
    />,
  );
  await user.click(screen.getByRole("button", { name: /作業 1 件/ }));
  const row = screen.getByRole("button", { name: /^aurora 【報告】 直しました/ });
  expect(row.getAttribute("aria-expanded")).toBe("false");

  expect(row.nextElementSibling).toBeNull();

  await user.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(row.nextElementSibling?.textContent).toBe("【報告】\n直しました\nテストも通りました");

  await user.click(row);
  expect(row.nextElementSibling).toBeNull();
});

test("相手の無いやり取り(引き継ぎ)は、開いても頭の文が空にならず、本文の全体が出る", async () => {
  const user = userEvent.setup();
  const text = "このタスクは warden-tf が作業していました。\n続きをお願いします";
  render(
    <WorkGroup tools={[tool({ id: "h", name: "tsumugi:handoff", label: "アプリからの知らせ", peer: "", text })]} />,
  );
  await user.click(screen.getByRole("button", { name: /作業 1 件/ }));
  const row = screen.getByRole("button", { name: /^このタスクは warden-tf が作業していました。/ });

  await user.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(row.textContent).toContain("このタスクは");
  expect(row.nextElementSibling?.textContent).toBe(text);
});
