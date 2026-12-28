import { expect, test } from "./fixture";
import { openTask, replies, send } from "./steps";

test("許可の確認に答えると、続きが進む", async ({ app }) => {
  const { page } = app;
  await openTask(app);
  const conversation = page.getByRole("region", { name: "会話" });
  const allow = conversation.getByRole("button", { name: "許可", exact: true });
  const deny = conversation.getByRole("button", { name: "拒否", exact: true });

  await send(page, "許可をください");
  await expect(conversation.getByText("実行の許可を求めています")).toBeVisible();
  await expect(conversation.getByText("Bash echo こんにちは")).toBeVisible();
  // 答えるまでは進まない
  await expect(replies(page)).toHaveCount(0);
  await allow.click();
  await expect(replies(page)).toHaveCount(1);
  await expect(replies(page)).toContainText("許可されました");
  await expect(conversation.getByText("許可しました")).toBeVisible();
  await expect(allow).toHaveCount(0);

  await send(page, "許可をください");
  await deny.click();
  await expect(replies(page)).toHaveCount(2);
  await expect(replies(page).last()).toContainText("拒否されました");
  await expect(conversation.getByText("拒否しました")).toBeVisible();
  await expect(deny).toHaveCount(0);
});
