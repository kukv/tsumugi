import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { type SearchOption, SearchList } from "./SearchList";

const repos = (count: number): SearchOption[] =>
  Array.from({ length: count }, (_, i) => ({
    value: `/Users/me/ghq/github.com/kukv/repo-${i + 1}`,
    label: `ghq/github.com/kukv/repo-${i + 1}`,
  }));
const more = "ほかにもあります。続けて入力すると絞り込めます";

async function search(options: SearchOption[], text: string, error?: string) {
  const user = userEvent.setup();
  render(
    <SearchList
      label="リポジトリ"
      placeholder="名前で検索"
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

test("見出しを / でも \\ でも分けて、最後をリポジトリ名として出す", async () => {
  const user = await search(
    [
      { value: "/Users/me/ghq/github.com/kukv/tsumugi", label: "ghq/github.com/kukv/tsumugi" },
      { value: "C:\\Users\\me\\src\\api", label: "src\\api" },
    ],
    "tsumugi",
  );
  const [tsumugi] = results();
  expect(within(tsumugi).getByText("tsumugi")).toBeTruthy();
  expect(within(tsumugi).getByText("ghq/github.com/kukv")).toBeTruthy();

  await user.clear(screen.getByRole("textbox", { name: "リポジトリ" }));
  await user.type(screen.getByRole("textbox", { name: "リポジトリ" }), "api");
  const [api] = results();
  expect(within(api).getByText("api")).toBeTruthy();
  expect(within(api).getByText("src")).toBeTruthy();
});
