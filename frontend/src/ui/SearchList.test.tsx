import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { SearchList } from "./SearchList";

const repos = (count: number) => Array.from({ length: count }, (_, i) => `github.com/kukv/repo-${i + 1}`);
const more = "ほかにもあります。続けて打つと絞り込めます";

async function search(options: string[], text: string, error?: string) {
  const user = userEvent.setup();
  render(
    <SearchList
      label="リポジトリ"
      placeholder="名前で探す"
      options={options}
      selected={[]}
      onToggle={() => {}}
      loading={false}
      error={error}
    />,
  );
  await user.type(screen.getByRole("textbox", { name: "リポジトリ" }), text);
  return user;
}

const results = () => within(screen.getByRole("list", { name: "検索結果" })).getAllByRole("button");

test("21 件あれば 20 件だけ並べ、ほかにもあることを画面と読み上げで伝える。絞り込むと消える", async () => {
  const user = await search(repos(21), "repo");
  expect(results()).toHaveLength(20);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe(more);
  expect(status.classList.contains("sr-only")).toBe(false);

  await user.keyboard("-21");
  expect(results()).toHaveLength(1);
  expect(status.textContent).toBe("1 件");
  expect(status.classList.contains("sr-only")).toBe(true);
});

test("ちょうど 20 件なら、ほかにもあるとは言わない", async () => {
  await search(repos(20), "repo");
  expect(results()).toHaveLength(20);
  expect(screen.getByRole("status").textContent).toBe("20 件");
});

test("読み込みに失敗したら、理由を読み上げる", async () => {
  await search([], "repo", "予期しないエラーが起きました");
  expect(screen.getByRole("alert").textContent).toBe("予期しないエラーが起きました");
});
