import type { Page } from "@playwright/test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./fixture";
import { openTask, replies, send } from "./steps";

// サイドバーの greet の行のメニュー。行があるかどうかも、これで見る
const rowMenu = (page: Page) => page.getByRole("button", { name: "greet のメニュー" });

async function choose(page: Page, item: string): Promise<void> {
  await rowMenu(page).click();
  await page.getByRole("dialog", { name: "greet" }).getByRole("button", { name: item, exact: true }).click();
}

test("破棄すると、一覧とフォルダから消える", async ({ app }) => {
  const { page } = app;
  const worktree = await openTask(app);
  // 未コミットの変更があるときだけ、破棄になる
  writeFileSync(path.join(worktree, "memo.txt"), "書きかけ");

  await choose(page, "タスクを削除");
  const dialog = page.getByRole("dialog", { name: "タスクを削除" });
  await expect(dialog.getByText("memo.txt")).toBeVisible();
  await dialog.getByRole("button", { name: "破棄して削除" }).click();

  await expect(dialog).toBeHidden();
  await expect(rowMenu(page)).toHaveCount(0);
  await expect(page.getByText("まだありません")).toBeVisible();
  // アーカイブに移っただけではない
  await expect(page.getByRole("button", { name: "アーカイブ済み" })).toHaveCount(0);
  await expect.poll(() => existsSync(path.dirname(worktree))).toBe(false);
});

test("アーカイブすると、フォルダは残り、戻せる", async ({ app }) => {
  const { page } = app;
  const worktree = await openTask(app);
  const memo = path.join(worktree, "memo.txt");
  writeFileSync(memo, "書きかけ");

  await choose(page, "アーカイブ");
  const archived = page.getByRole("button", { name: "アーカイブ済み 1" });
  await expect(archived).toBeVisible();
  await expect(rowMenu(page)).toHaveCount(0);
  await expect.poll(() => existsSync(memo)).toBe(true);

  await archived.click();
  await page.getByRole("button", { name: "greet を戻す" }).click();
  await expect(rowMenu(page)).toBeVisible();
  await expect(archived).toHaveCount(0);
  await expect.poll(() => existsSync(memo)).toBe(true);
  // アーカイブ中は断られる送信が、また通る
  await send(page, "戻したあと");
  await expect(replies(page)).toContainText("受け取りました: 戻したあと");
});

// 許可の答えを待っているあいだは、claude が動いたまま
test("claude が動いているタスクをアーカイブすると、止まり、戻して続けられる", async ({ app }) => {
  const { page } = app;
  await openTask(app);
  const conversation = page.getByRole("region", { name: "会話" });
  await send(page, "許可をください");
  await expect(conversation.getByText("実行の許可を求めています")).toBeVisible();

  await choose(page, "アーカイブ");
  const dialog = page.getByRole("dialog", { name: "タスクをアーカイブ" });
  await dialog.getByRole("button", { name: "アーカイブ" }).click();
  const archived = page.getByRole("button", { name: "アーカイブ済み 1" });
  await expect(archived).toBeVisible();
  await expect(rowMenu(page)).toHaveCount(0);

  await archived.click();
  await page.getByRole("button", { name: "greet を戻す" }).click();
  await expect(rowMenu(page)).toBeVisible();
  await expect(page.getByRole("article", { name: "あなた" })).toContainText("許可をください");
  // 止めたときに、待っていた確認が無効になっている
  await expect(conversation.getByText("プロセスが停止したため無効になりました")).toBeVisible();
  await send(page, "戻したあと");
  await expect(replies(page)).toContainText("受け取りました: 戻したあと");
});
