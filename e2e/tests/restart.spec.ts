import { expect, test } from "./fixture";
import { openTask, replies, send } from "./steps";

test("起動し直しても、会話が残る", async ({ app }) => {
  const { page, restart } = app;
  await openTask(app);
  await send(page, "起動し直す前");
  await expect(replies(page)).toContainText("受け取りました: 起動し直す前");

  await restart();

  await expect(page.getByRole("article", { name: "あなた" })).toContainText("起動し直す前");
  await expect(replies(page)).toContainText("受け取りました: 起動し直す前");
  await send(page, "起動し直したあと");
  await expect(replies(page)).toHaveCount(2);
  await expect(replies(page).last()).toContainText("受け取りました: 起動し直したあと");
});
