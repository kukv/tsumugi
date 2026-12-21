import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { Markdown } from "./Markdown";

test("GFM を描く: 見出し、箇条書き、表、コード、強調", () => {
  renderWithApi(
    <Markdown
      source={[
        "## 結果",
        "",
        "- **hidden-content-scan**: 0 件",
        "- `terraform-plan-comment-action`: 0 件",
        "",
        "| リポ | 件数 |",
        "|---|---|",
        "| a | 0 |",
        "",
        "```diff",
        "+ 追加した行",
        "```",
      ].join("\n")}
    />,
  );
  expect(screen.getByRole("heading", { level: 2, name: "結果" })).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByText("hidden-content-scan").tagName).toBe("STRONG");
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByText("+ 追加した行").closest("pre")).toBeTruthy();
});

test("1 つの改行も改行として出す(エージェントの報告は空行なしで行を分ける)", () => {
  const { container } = renderWithApi(<Markdown source={"【報告】\nやったこと: 調べた"} />);
  expect(container.querySelector("br")).toBeTruthy();
});

test("生の HTML は描かず、文字のまま出す", () => {
  const { container } = renderWithApi(<Markdown source={'<img src="https://example.com/x.png"> と <b>太字</b>'} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("b")).toBeNull();
});

test("リンクはアプリの中で開かず、外のブラウザで開く", async () => {
  const user = userEvent.setup();
  const openUrl = vi.fn(async () => {});
  renderWithApi(<Markdown source="[PR](https://github.com/kukv/tsumugi/pull/3)" />, { api: fakeApi({ openUrl }) });

  await user.click(screen.getByRole("link", { name: "PR" }));
  expect(openUrl).toHaveBeenCalledWith("https://github.com/kukv/tsumugi/pull/3");
});

test("http(s) でないリンクはリンクにしない", () => {
  const { container } = renderWithApi(<Markdown source="[開く](javascript:void) と [ファイル](file:///etc/hosts)" />);
  expect(screen.queryAllByRole("link")).toHaveLength(0);
  expect(container.textContent).toBe("開く と ファイル");
});

test("画像は読み込まず、リンクにする(外へ中身を送らないため)", () => {
  const { container } = renderWithApi(<Markdown source="![図](https://example.com/a.png)" />);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("link", { name: "図" })).toBeTruthy();
});
