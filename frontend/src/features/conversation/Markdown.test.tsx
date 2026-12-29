import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Api } from "../../api/client";
import { NoticeHost } from "../../app/NoticeHost";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { Markdown } from "./Markdown";

test("GFM を描く: 見出し、箇条書き、表、コード、強調", () => {
  renderWithApi(
    <Markdown
      source={[
        "## 結果",
        "",
        "- **lint-kit**: 0 件",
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
  expect(screen.getByText("lint-kit").tagName).toBe("STRONG");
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

test("コードブロックの中身を、飾りの無い文字のままコピーする", async () => {
  const user = userEvent.setup();
  const copyText = vi.fn(async () => {});
  renderWithApi(<Markdown source={"```sh\necho a\n\necho b\n```"} />, { api: fakeApi({ copyText }) });

  await user.click(screen.getByRole("button", { name: "コピー" }));
  expect(copyText).toHaveBeenCalledWith("echo a\n\necho b");
  expect(await screen.findByRole("button", { name: "コピー済み" })).toBeTruthy();
});

test("mermaid を図で出し、コードに切り替えられる。コピーは元のコード", async () => {
  const user = userEvent.setup();
  const copyText = vi.fn(async () => {});
  renderWithApi(<Markdown source={"```mermaid\nflowchart LR\n  A[受付] --> B\n```"} />, {
    api: fakeApi({ copyText }),
  });

  const img = await screen.findByRole("img", { name: "mermaid の図" }, { timeout: 5000 });
  expect(decodeURIComponent(img.getAttribute("src") ?? "")).toContain("受付");
  await user.click(screen.getByRole("button", { name: "コピー" }));
  expect(copyText).toHaveBeenCalledWith("flowchart LR\n  A[受付] --> B");

  await user.click(screen.getByRole("button", { name: "コードを表示" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText(/A\[受付\]/).closest("pre")).toBeTruthy();
});

test("書き間違えた mermaid は、コードのまま出して図を表示できないと知らせる", async () => {
  renderWithApi(<Markdown source={"```mermaid\nflowchart LR\n  A -->\n```"} />);
  expect(await screen.findByText("図を表示できません。", {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.getByText(/A -->/).closest("pre")).toBeTruthy();
});

test("SVG は画面に埋め込まず、画像として出す(スクリプトと外の画像を動かさないため)", async () => {
  const svg = '<svg viewBox="0 0 40 20"><image href="https://example.com/a.png"/></svg>';
  const { container } = renderWithApi(<Markdown source={`\`\`\`svg\n${svg}\n\`\`\``} />);

  const img = await screen.findByRole("img", { name: "SVG の図" });
  expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  expect(container.querySelector("image")).toBeNull();
});

test("SVG の図はファイルに保存でき、保存した名前を知らせる。mermaid には出さない", async () => {
  const user = userEvent.setup();
  const saveSvg = vi.fn<Api["saveSvg"]>(async () => "diagram-2.svg");
  const source = '```svg\n<svg viewBox="0 0 40 20"/>\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```';
  renderWithApi(
    <>
      <Markdown source={source} />
      <NoticeHost />
    </>,
    { api: fakeApi({ saveSvg }) },
  );

  await screen.findByRole("img", { name: "SVG の図" });
  await screen.findByRole("img", { name: "mermaid の図" }, { timeout: 5000 });
  await user.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(saveSvg.mock.calls[0]?.[0]).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(await screen.findByText("ダウンロードフォルダに diagram-2.svg を保存しました。")).toBeTruthy();
});
